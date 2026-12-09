import test from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {ingest} from "../src/office/intake.js";
import {joint,spans,pairs} from "../src/office/joint.js";
import {Registry} from "../src/lab/registry.js";
import {configuration,registry,trial,header,points,temporary,put} from "./fixture.js";

function records(){
  // Low-range meter saturates at 1800 ms; the high-range meter covers the rest.
  const low=[0,1800,4000,6000,8000].map(tick=>({tick,mw:500,mc:21000}));
  const high=[0,1800,4000,6000,8000].map(tick=>({tick,mw:505,mc:21000}));
  return {low,high};
}

function registryWithLowRange(overrides:(raw:ReturnType<typeof configuration>)=>void=()=>{}){
  const raw=configuration();
  raw.meters[0].capacityMw=2000;
  overrides(raw);
  return new Registry(raw);
}

async function inputs(root:string,low:Buffer,high:Buffer){
  const a=await ingest(await put(root,"low.log",low),registryWithLowRange(),1,false,false);
  const b=await ingest(await put(root,"high.log",high),registryWithLowRange(),3,false,false);
  return {a,b};
}

const request={pairs:[{id:"Joint",specimen:"Cooler1",protocol:"Standard",toleranceMw:10,
  low:{meter:"MeterA",run:"Low1"},high:{meter:"MeterB",run:"High1"}}]};

function paired(lowPoints=records().low,highPoints=records().high,extra:object={}){
  return {
    low:trial({run:"Low1",meter:"MeterA",...extra},lowPoints),
    high:trial({run:"High1",meter:"MeterB",seq:1,started:1000,...extra},highPoints),
    reverseHigh:trial({run:"High1",meter:"MeterB",seq:1,started:1000,...extra},highPoints)
  };
}

test("两台仪表的记录按仪表选择并只累计一次电量",()=>temporary(async root=>{
  const data=paired();
  const {a,b}=await inputs(root,data.low,data.high);
  const report=joint([a,b],pairs(request));
  const row=report.pairs[0];
  assert.equal(row.low.meter,"MeterA");
  assert.equal(row.high.meter,"MeterB");
  assert.equal(row.state,"eligible");
  assert.equal(row.complete,true);
  // 505 mW over 8000 ms, counted once rather than 500+505 added together.
  assert.equal(row.mwms,500*8000);
  assert.equal(row.settledMwms,row.mwms);
  assert.equal(row.provisionalMwms,0);
  assert.equal(row.originals.length,2);
}));

test("低量程饱和后由高量程连续累计，覆盖率仍可确定",()=>temporary(async root=>{
  const data=records();
  const saturated=[0,1800].map(tick=>({tick,mw:500,mc:21000}))
    .concat([4000,6000,8000].map(tick=>({tick,mw:9000,mc:21000})));
  const {a,b}=await inputs(root,paired(saturated,data.high).low,paired(saturated,data.high).high);
  const row=joint([a,b],pairs(request)).pairs[0];
  assert.equal(row.complete,true);
  assert.equal(row.state,"eligible");
  // MeterA is rejected at 1800 ms and later; MeterB carries all eight seconds.
  const settled=row.phases.flatMap(phase=>phase.spans).filter(span=>span.status==="settled");
  assert.ok(settled.some(span=>span.meter==="MeterA"));
  assert.ok(settled.some(span=>span.meter==="MeterB"));
  assert.equal(row.mwms,500*1800+505*6200);
}));

test("同一有效区间偏差超过登记容差时待复核，不选较低功率",()=>temporary(async root=>{
  const data=records();
  const far=data.high.map(point=>({...point,mw:900}));
  const {a,b}=await inputs(root,paired(data.low,far).low,paired(data.low,far).high);
  const row=joint([a,b],pairs(request)).pairs[0];
  assert.equal(row.state,"needs_review");
  assert.equal(row.complete,false);
  assert.ok(row.review.length>0);
  assert.equal(row.settledMwms,0);
  assert.equal(row.mwms,0);
  assert.ok(row.notes.some(note=>note.code==="joint_conflict"));
  assert.ok(row.evidenceNeeded.some(item=>item.kind==="review"));
}));

test("后到记录补全先前待证跨度，先到记录保留已确定跨度",()=>temporary(async root=>{
  const data=paired();
  const onlyHigh=await ingest(await put(root,"high.log",data.high),registryWithLowRange(),1,false,false);
  const first=spans([onlyHigh],pairs(request)).pairs[0];
  assert.equal(first.originals.length,1);
  assert.equal(first.originals[0].role,"high");
  assert.equal(first.complete,false);
  assert.equal(first.state,"needs_review");
  assert.ok(first.awaiting.length>0);
  // The high meter alone cannot settle any span: the missing low meter might
  // either corroborate it or exceed the tolerance, so all coverage awaits it.
  assert.equal(first.determined.length,0);
  assert.ok(first.spans.every(span=>span.status==="awaiting"&&span.meter==="MeterB"));
  assert.ok(first.evidenceNeeded.some(item=>item.kind==="record"));
  const both=await inputs(root,data.low,data.high);
  const second=spans([both.a,both.b],pairs(request)).pairs[0];
  assert.equal(second.complete,true);
  assert.equal(second.awaiting.length,0);
  assert.equal(second.determined.length>0,true);
  assert.equal(second.originals.length,2);
  assert.equal(second.originals.map(row=>row.role).sort().join(","), "high,low");
}));

test("任意切分与重发不改变仪表选择、结果和原件依据",()=>temporary(async root=>{
  const data=paired();
  const whole=await inputs(root,data.low,data.high);
  const baseline=joint([whole.a,whole.b],pairs(request)).pairs[0];
  for(const width of [1,7,8192]){
    const a=await ingest(await put(root,"low.log",data.low),registryWithLowRange(),width,false,false);
    const b=await ingest(await put(root,"high.log",data.high),registryWithLowRange(),width,false,false);
    const row=joint([a,b],pairs(request)).pairs[0];
    assert.deepEqual(row,baseline);
  }
  const retransmitted=Buffer.concat([data.low,data.low]);
  const a=await ingest(await put(root,"dup.log",retransmitted),registryWithLowRange(),13,false,false);
  const b=await ingest(await put(root,"high.log",data.high),registryWithLowRange(),13,false,false);
  const row=joint([a,b],pairs(request)).pairs[0];
  assert.equal(row.state,baseline.state);
  assert.equal(row.mwms,baseline.mwms);
  assert.equal(row.originals.length,2);
  assert.deepEqual(row.originals.map(item=>item.header.from),baseline.originals.map(item=>item.header.from));

}));

test("两台仪表必须是同一台样机的同一测量时段",()=>temporary(async root=>{
  const data=paired(records().low,records().high,{specimen:"Cooler2"});
  await assert.rejects(async()=>{
    const {a,b}=await inputs(root,paired().low,data.high);
    joint([a,b],pairs(request));
  },{code:"joint_session"});
}));

test("登记容差必须事先存在且不能缺省",()=>{
  assert.throws(()=>pairs({pairs:[{id:"Joint",low:"MeterA",high:"MeterB"}]}),{code:"joint_tolerance"});
  assert.throws(()=>pairs({pairs:[{id:"Joint",toleranceMw:5,low:"MeterA",high:"MeterA"}]}),{code:"joint_meter"});
  assert.throws(()=>pairs({pairs:[]}),{code:"joint_empty"});
});

test("登记顺序与来件先后不改变低高量程选择",()=>temporary(async root=>{
  const data=paired();
  const {a,b}=await inputs(root,data.low,data.high);
  const swapped=joint([b,a],pairs({pairs:[{id:"Joint",specimen:"Cooler1",protocol:"Standard",
    toleranceMw:10,meters:["MeterB","MeterA"],runs:["High1","Low1"]}]})).pairs[0];
  const declared=joint([a,b],pairs(request)).pairs[0];
  assert.equal(swapped.low.meter,"MeterA");
  assert.equal(swapped.high.meter,"MeterB");
  assert.equal(swapped.low.capacityMw,2000);
  assert.equal(swapped.high.capacityMw,20000);
  assert.equal(swapped.state,declared.state);
  assert.equal(swapped.mwms,declared.mwms);
  assert.deepEqual(swapped.spans.map(span=>[span.from,span.to,span.status]),
    declared.spans.map(span=>[span.from,span.to,span.status]));
}));

test("阶段限值按联合后的一次电量判断，不足覆盖仍待补证",()=>temporary(async root=>{
  const data=records();
  // Only the first 4000 ms of the second phase is measured; the rest is a hole.
  const short=[0,1800,4000,6000].map(tick=>({tick,mw:500,mc:21000}));
  const {a,b}=await inputs(root,paired(short,short).low,paired(short,short).high);
  const row=joint([a,b],pairs(request)).pairs[0];
  assert.equal(row.complete,false);
  assert.equal(row.state,"needs_review");
  assert.deepEqual(row.phases.map(phase=>[phase.id,phase.covered,phase.unresolved]),
    [["Warm",4000,0],["Steady",2000,2000]]);
  assert.ok(row.missing.length>0);
  assert.ok(row.evidenceNeeded.some(item=>item.kind==="coverage"));
}));
