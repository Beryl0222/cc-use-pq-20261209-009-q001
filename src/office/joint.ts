import {check,type Source} from "../tape/lines.js";
import {compare,key,label,list,number,unique} from "../tape/fields.js";
import {type Ingested} from "./intake.js";
import {type Note} from "../lab/calibration.js";
import {type PhaseResult} from "../lab/energy.js";
import {type Protocol} from "../lab/registry.js";
import {type Result} from "../lab/ledger.js";

export interface JointMember {
  meter:string;
  run:string|null;
}

export interface Joint {
  id:string;
  specimen:string|null;
  protocol:string|null;
  toleranceMw:number;
  members:[JointMember,JointMember];
  ordered:boolean;
  extraRuns:[string,string]|null;
}

interface Reading {
  meter:string;
  run:string;
  mw:number;
  mc:number;
  source:Source;
}

export interface JointSpan {
  phase:string;
  from:number;
  to:number;
  status:"settled"|"conflict"|"awaiting"|"missing";
  meter:string|null;
  mw:number|null;
  energy:number;
  deviation:number|null;
  low:Reading|null;
  high:Reading|null;
}

export interface JointPhase {
  id:string;
  from:number;
  to:number;
  covered:number;
  confirmed:number;
  provisional:number;
  unresolved:number;
  mwms:number;
  settledMwms:number;
  provisionalMwms:number;
  cap:number;
  complete:boolean;
  spans:JointSpan[];
}

export interface Original {
  role:"low"|"high";
  run:string;
  meter:string;
  state:Result["state"];
  input:{index:number;bytes:number;sha256:string};
  header:Source;
  end:Source;
}

export interface EvidenceNeed {
  kind:"record"|"coverage"|"review";
  phase:string|null;
  from:number|null;
  to:number|null;
  run:string|null;
  meter:string|null;
  message:string;
}

export interface JointResult {
  id:string;
  specimen:string|null;
  protocol:string|null;
  bench:string|null;
  started:number|null;
  toleranceMw:number;
  low:{meter:string;run:string|null;present:boolean;capacityMw:number|null};
  high:{meter:string;run:string|null;present:boolean;capacityMw:number|null};
  complete:boolean;
  state:Result["state"];
  mwms:number;
  settledMwms:number;
  provisionalMwms:number;
  acceptedPoints:number;
  minimumPoints:number|null;
  phases:JointPhase[];
  spans:JointSpan[];
  determined:JointSpan[];
  review:JointSpan[];
  awaiting:JointSpan[];
  missing:JointSpan[];
  evidenceNeeded:EvidenceNeed[];
  notes:Note[];
  originals:Original[];
}

interface Located {
  input:Ingested;
  index:number;
  result:Result;
}

const pairKeys=["id","name","specimen","protocol","toleranceMw","tolerance","meters","runs","low","high"];

function row(raw:unknown,at=0):Record<string,unknown>{
  check(raw!==null&&typeof raw==="object"&&!Array.isArray(raw),"joint_object",at,"联合登记项须是登记对象");
  return raw as Record<string,unknown>;
}

function member(raw:unknown,at:number):{meter:string;run:string|null}{
  if(typeof raw==="string") return {meter:key(raw,at),run:null};
  const value=row(raw,at);
  const keys=Object.keys(value);
  check(keys.every(k=>k==="meter"||k==="run"),"joint_fields",at,"仪表成员只能登记编号与试验号");
  return {meter:key(value.meter,at),run:value.run===undefined?null:key(value.run,at)};
}

function tolerance(value:unknown,at:number){
  check(value!==undefined,"joint_tolerance",at,"联合测量须事先登记容差");
  return number(value,0,2_000_000,at);
}

function item(raw:unknown,index:number):Joint{
  const value=row(raw);
  const at=0;
  check(Object.keys(value).every(k=>pairKeys.includes(k)),"joint_fields",at,"联合登记含未约定字段");
  const id=value.id!==undefined?key(value.id):value.name!==undefined?key(value.name):null;
  const specimen=value.specimen===undefined?null:key(value.specimen);
  const protocol=value.protocol===undefined?null:key(value.protocol);
  check(!(value.toleranceMw!==undefined&&value.tolerance!==undefined),"joint_tolerance",at,"容差只能登记一次");
  const toleranceMw=tolerance(value.toleranceMw??value.tolerance,at);
  const hasSides=value.low!==undefined||value.high!==undefined;
  const hasLists=value.meters!==undefined||value.runs!==undefined;
  check((hasSides&&!hasLists)||(!hasSides&&hasLists),"joint_members",at,"联合登记须声明两台仪表");
  let members:[JointMember,JointMember];
  let ordered:boolean;
  let extraRuns:[string,string]|null=null;
  if(hasSides){
    check(value.low!==undefined&&value.high!==undefined,"joint_members",at,"联合登记须同时包含低量程与高量程仪表");
    const low=member(value.low,at);
    const high=member(value.high,at);
    check(low.meter!==high.meter,"joint_meter",at,"联合测量的两台仪表须互不相同");
    check(low.run===null||high.run===null||low.run!==high.run,"joint_run",at,"联合测量的两份记录须互不相同");
    members=[low,high];
    ordered=true;
  }else{
    check(value.meters!==undefined,"joint_members",at,"联合登记缺少仪表清单");
    const meters=list(value.meters,2).map(raw=>key(raw,at));
    check(meters.length===2,"joint_members",at,"联合测量一次须登记两台仪表");
    check(meters[0]!==meters[1],"joint_meter",at,"联合测量的两台仪表须互不相同");
    const runs=value.runs===undefined?null:list(value.runs,2).map(raw=>key(raw,at));
    check(runs===null||runs.length===2,"joint_run",at,"联合登记须给出两份记录");
    check(runs===null||runs[0]!==runs[1],"joint_run",at,"联合测量的两份记录须互不相同");
    members=[{meter:meters[0],run:null},{meter:meters[1],run:null}];
    ordered=false;
    extraRuns=runs as [string,string]|null;
  }
  const chosen=id??[members[0].meter,members[1].meter].sort(compare).join("-")+(specimen?"/"+specimen:"");
  return {id:chosen,specimen,protocol,toleranceMw,members,ordered,extraRuns};
}

export function pairs(raw:unknown):Joint[]{
  let source:unknown[];
  if(Array.isArray(raw)){
    source=raw;
  }else{
    const value=row(raw);
    check(Object.keys(value).every(k=>k==="name"||k==="pairs"||k==="joints"),"joint_fields",0,"联合登记含未约定字段");
    check(!(value.pairs!==undefined&&value.joints!==undefined),"joint_fields",0,"联合登记清单只能出现一次");
    if(value.name!==undefined) label(value.name);
    const listed=value.pairs??value.joints;
    check(listed!==undefined,"joint_empty",0,"联合登记缺少清单");
    source=list(listed,200);
  }
  check(source.length,"joint_empty",0,"联合登记没有项目");
  const values=source.map(item);
  unique(values,value=>value.id,"joint_repeat");
  return values;
}

function fingerprint(inputs:Ingested[]){
  check(inputs.length,"joint_input",0,"联合测量至少需要一份来件");
  const first=inputs[0].ledger.registry.fingerprint;
  for(const input of inputs) check(input.ledger.registry.fingerprint===first,"joint_registry",0,"联合来件采用不同登记");
  return first;
}

function collect(inputs:Ingested[]){
  fingerprint(inputs);
  const map=new Map<string,Located>();
  for(const [index,input] of inputs.entries()){
    check(!input.error,"input_partial",input.parsed,"残缺的来件不能用于联合测量");
    for(const result of input.ledger.results()){
      const run=result.header.run;
      const prior=map.get(run);
      if(prior){
        const semantic=input.ledger.packet(run).semantic;
        const other=prior.input.ledger.packet(run).semantic;
        check(semantic===other,"run_conflict",result.header.source.from,"同编号试验与此前记录不同");
        continue;
      }
      map.set(run,{input,index,result});
    }
  }
  return map;
}

interface Slot extends JointMember {
  located:Located|undefined;
}

function occupants(joint:Joint,map:Map<string,Located>,inputs:Ingested[]):[Slot,Slot]{
  const slots:Slot[]=joint.members.map(member=>({meter:member.meter,run:member.run,located:undefined}));
  const taken=new Set<string>();
  const place=(run:string,expected:string)=>{
    const found=map.get(run);
    if(!found) return;
    check(found.result.header.meter===expected,"joint_meter",found.result.header.source.from,"记录仪表与联合登记不符");
    const slot=slots.find(value=>value.meter===expected);
    check(slot&&!slot.located&&!taken.has(run),"joint_run",found.result.header.source.from,"联合登记把同一记录指派给两台仪表");
    slot.located=found;
    slot.run=run;
    taken.add(run);
  };
  if(joint.ordered){
    for(const slot of slots) if(slot.run) place(slot.run!,slot.meter);
  }else{
    // Unordered registration: meters identify the sides and the runs are a
    // pool. Each record is placed by its own registered instrument, so
    // delivery order and run-list order cannot change meter selection.
    const runs=[...(joint.extraRuns??[]),...[...map.keys()]];
    for(const run of runs){
      if(taken.has(run)) continue;
      const found=map.get(run);
      if(!found) continue;
      const slot=slots.find(value=>value.meter===found.result.header.meter&&!value.located&&!value.run);
      if(!slot) continue;
      slot.located=found;
      slot.run=run;
      taken.add(run);
    }
    const waiting=(joint.extraRuns??[]).filter(run=>!map.has(run)&&!slots.some(slot=>slot.run===run));
    for(const run of waiting){
      const slot=slots.find(value=>!value.run);
      check(slot,"joint_run",0,"联合登记给出的记录多于仪表");
      slot.run=run;
    }
  }
  for(const slot of slots){
    if(slot.located||slot.run) continue;
    const found=auto(slot,joint,map,taken);
    slot.located=found;
    if(found){slot.run=found.result.header.run;taken.add(slot.run);}
  }
  return slots as [Slot,Slot];
}

function auto(slot:Slot,joint:Joint,map:Map<string,Located>,taken:Set<string>){
  if(joint.specimen===null) return undefined;
  const matches=[...map.values()].filter(located=>!taken.has(located.result.header.run)&&
    located.result.header.meter===slot.meter&&located.result.header.specimen===joint.specimen&&
    (joint.protocol===null||located.result.header.protocol===joint.protocol));
  check(matches.length<=1,"joint_ambiguous",0,"同一仪表有多份记录，须登记具体试验号");
  return matches[0];
}

function ordered(joint:Joint,slots:[Slot,Slot],inputs:Ingested[]):[Slot,Slot]{
  const left=capacityOf(inputs,slots[0].meter);
  const right=capacityOf(inputs,slots[1].meter);
  check(left!==null&&right!==null,"joint_meter",0,"联合登记的仪表不在登记簿中");
  if(joint.ordered) return slots;
  return left<right||(left===right&&compare(slots[0].meter,slots[1].meter)<=0)?slots:[slots[1],slots[0]];
}

function session(joint:Joint,low:Slot,high:Slot){
  const a=low.located?.result;
  const b=high.located?.result;
  for(const result of [a,b]){
    if(!result) continue;
    if(joint.specimen!==null) check(result.header.specimen===joint.specimen,"joint_session",result.header.source.from,"记录样品与联合登记不符");
    if(joint.protocol!==null) check(result.header.protocol===joint.protocol,"joint_session",result.header.source.from,"记录协议与联合登记不符");
  }
  if(!a||!b) return;
  check(a.header.specimen===b.header.specimen,"joint_session",b.header.source.from,"两份记录不是同一台样机");
  check(a.header.protocol===b.header.protocol,"joint_session",b.header.source.from,"两份记录不是同一试验协议");
  check(a.header.bench===b.header.bench,"joint_session",b.header.source.from,"两份记录不在同一试验台");
  check(a.header.started===b.header.started,"joint_session",b.header.source.from,"两份记录不是同一测量时段");
}

function phaseOf(result:Result|undefined,id:string):PhaseResult|undefined{
  return result?.phases.find(phase=>phase.id===id);
}

function reading(slot:Slot,interval:PhaseResult["intervals"][number]):Reading{
  return {meter:slot.meter,run:slot.located!.result.header.run,mw:interval.mw,mc:interval.mc,source:interval.source};
}

function boundaries(phase:Protocol["phases"][number],results:(PhaseResult|undefined)[]){
  const stops=new Set<number>([phase.from,phase.to]);
  for(const result of results){
    if(!result) continue;
    for(const interval of result.intervals){
      const from=Math.max(interval.from,phase.from);
      const to=Math.min(interval.to,phase.to);
      if(from<to){stops.add(from);stops.add(to);}
    }
  }
  return [...stops].sort((a,b)=>a-b);
}

function slice(result:PhaseResult|undefined,at:number){
  return result?.intervals.find(interval=>interval.from<=at&&at<interval.to);
}

function jointPhase(phase:Protocol["phases"][number],low:Slot,high:Slot,
  lowPhase:PhaseResult|undefined,highPhase:PhaseResult|undefined,toleranceMw:number,notes:Note[]):JointPhase{
  const lowPresent=low.located!==undefined;
  const highPresent=high.located!==undefined;
  const stops=boundaries(phase,[lowPhase,highPhase]);
  const spans:JointSpan[]=[];
  let covered=0;
  let confirmed=0;
  let provisional=0;
  let unresolved=0;
  let mwms=0;
  let settledMwms=0;
  let provisionalMwms=0;
  for(let i=1;i<stops.length;i++){
    const from=stops[i-1];
    const to=stops[i];
    const l=slice(lowPhase,from);
    const h=slice(highPhase,from);
    let status:JointSpan["status"];
    let meter:string|null=null;
    let mw:number|null=null;
    let deviation:number|null=null;
    if(l&&h){
      deviation=l.mw-h.mw;
      if(Math.abs(deviation)>toleranceMw){
        status="conflict";
      }else{
        status="settled";
        meter=low.meter;
        mw=l.mw;
      }
    }else if(l){
      status=highPresent?"settled":"awaiting";
      meter=low.meter;
      mw=l.mw;
    }else if(h){
      status=lowPresent?"settled":"awaiting";
      meter=high.meter;
      mw=h.mw;
    }else{
      status="missing";
    }
    const energy=mw===null?0:mw*(to-from);
    const lowReading=l?reading(low,l):null;
    const highReading=h?reading(high,h):null;
    if(status==="conflict"){
      // Both readings stay in the record: the interval is disputed, not
      // resolved by discarding the higher or lower one.
      const chosen=lowReading!.mw>=highReading!.mw?lowReading!:highReading!;
      notes.push({code:"joint_conflict",at:chosen.source.from,tick:from,
        message:"两台仪表在同一区间偏差超过登记容差"});
    }
    const span:JointSpan={phase:phase.id,from,to,status,meter,mw,energy,deviation,
      low:lowReading,high:highReading};
    spans.push(span);
    if(status==="settled"||status==="awaiting"){
      covered+=to-from;
      mwms+=energy;
      if(status==="settled"){confirmed+=to-from;settledMwms+=energy;}
      else {provisional+=to-from;provisionalMwms+=energy;}
    }else{
      unresolved+=to-from;
    }
  }
  if(covered<phase.to-phase.from){
    notes.push({code:"missing_coverage",at:0,tick:phase.from,message:"本阶段缺少联合可用计量跨度"});
  }
  if(mwms>phase.maxMwms){
    notes.push({code:"phase_limit",at:0,tick:phase.from,message:"此阶段联合累计电量超过协议限值"});
  }
  return {id:phase.id,from:phase.from,to:phase.to,covered,confirmed,provisional,unresolved,
    mwms,settledMwms,provisionalMwms,cap:phase.maxMwms,complete:confirmed===phase.to-phase.from,spans};
}

function original(role:"low"|"high",slot:Slot):Original{
  const located=slot.located!;
  const result=located.result;
  return {role,run:result.header.run,meter:result.header.meter,state:result.state,
    input:{index:located.index,bytes:located.input.bytes,sha256:located.input.sha256},
    header:result.header.source,end:result.end};
}

function review(joint:Joint,slots:[Slot,Slot],inputs:Ingested[]):JointResult{
  const [low,high]=slots;
  const lowResult=low.located?.result;
  const highResult=high.located?.result;
  const sample=lowResult??highResult;
  const registry=inputs[0].ledger.registry.roster();
  const specimen=joint.specimen??sample?.header.specimen??null;
  const protocol=joint.protocol??sample?.header.protocol??null;
  const method:Protocol|undefined=protocol?registry.protocols.find(value=>value.id===protocol):undefined;
  const notes:Note[]=[];
  const phases:JointPhase[]=method?method.phases.map(phase=>jointPhase(phase,low,high,
    phaseOf(lowResult,phase.id),phaseOf(highResult,phase.id),joint.toleranceMw,notes)):[];
  const spans=phases.flatMap(phase=>phase.spans);
  const total=phases.reduce((sum,phase)=>sum+phase.mwms,0);
  const settled=phases.reduce((sum,phase)=>sum+phase.settledMwms,0);
  const provisional=phases.reduce((sum,phase)=>sum+phase.provisionalMwms,0);
  const acceptedPoints=(lowResult?.acceptedPoints??0)+(highResult?.acceptedPoints??0);
  const both=low.located!==undefined&&high.located!==undefined;
  const voids=[lowResult,highResult].filter(result=>result?.state==="void");
  if(voids.length){
    notes.push({code:"joint_void",at:voids[0]!.end.from,tick:null,message:"联合测量中的试验已作废"});
  }
  if(!both){
    notes.push({code:"joint_waiting",at:0,tick:null,message:"联合测量尚缺另一台仪表的记录"});
  }
  if(method&&acceptedPoints<method.minimumPoints){
    notes.push({code:"point_minimum",at:0,tick:null,message:"联合有效读数少于规程规定"});
  }
  if(method&&total>method.cap){
    notes.push({code:"total_limit",at:0,tick:null,message:"联合总电量超过整次试验限值"});
  }
  const conflict=spans.filter(span=>span.status==="conflict");
  const complete=both&&!voids.length&&phases.every(phase=>phase.complete);
  const limited=notes.some(note=>note.code==="phase_limit"||note.code==="total_limit");
  const blocked=notes.some(note=>note.code!=="phase_limit"&&note.code!=="total_limit");
  const state:Result["state"]=voids.length?"void":blocked?"needs_review":limited?"over_limit":"eligible";
  const missing=spans.filter(span=>span.status==="missing");
  const awaiting=spans.filter(span=>span.status==="awaiting");
  const evidenceNeeded:EvidenceNeed[]=[];
  for(const slot of [low,high]){
    if(slot.located||!slot.run) continue;
    evidenceNeeded.push({kind:"record",phase:null,from:null,to:null,run:slot.run,meter:slot.meter,
      message:"缺少该仪表的完整原始记录"});
  }
  for(const span of conflict){
    evidenceNeeded.push({kind:"review",phase:span.phase,from:span.from,to:span.to,run:null,
      meter:[span.low?.meter,span.high?.meter].filter((value):value is string=>Boolean(value)).sort(compare).join(","),
      message:"两台仪表的偏差超过登记容差，须人工复核该区间"});
  }
  // One request covers every pending stretch that the same absent record would
  // settle; per-span entries would only repeat the same evidence.
  const waiting=awaiting.length?[low,high].find(slot=>!slot.located):undefined;
  if(waiting){
    const first=awaiting[0];
    const last=awaiting.at(-1)!;
    evidenceNeeded.push({kind:"record",phase:first.phase,from:first.from,to:last.to,
      run:waiting.run,meter:waiting.meter,
      message:"须待该仪表的记录到达后才能确定这些区间"});
  }
  for(const span of missing){
    evidenceNeeded.push({kind:"coverage",phase:span.phase,from:span.from,to:span.to,run:null,meter:null,
      message:"两台仪表均无有效覆盖，须补充计量"});
  }
  const originals:Original[]=[];
  if(low.located) originals.push(original("low",low));
  if(high.located) originals.push(original("high",high));
  return {id:joint.id,specimen,protocol,bench:sample?.header.bench??null,started:sample?.header.started??null,
    toleranceMw:joint.toleranceMw,
    low:{meter:low.meter,run:low.run,present:low.located!==undefined,capacityMw:deviceCapacity(registry,low.meter)},
    high:{meter:high.meter,run:high.run,present:high.located!==undefined,capacityMw:deviceCapacity(registry,high.meter)},
    complete,state,mwms:total,settledMwms:settled,provisionalMwms:provisional,acceptedPoints,
    minimumPoints:method?.minimumPoints??null,phases,spans,
    determined:spans.filter(span=>span.status==="settled"),review:conflict,awaiting,missing,
    evidenceNeeded,notes,originals};
}

function deviceCapacity(registry:ReturnType<Ingested["ledger"]["registry"]["roster"]>,meter:string){
  return registry.meters.find(value=>value.id===meter)?.capacityMw??null;
}

function capacityOf(inputs:Ingested[],meter:string){
  return deviceCapacity(inputs[0].ledger.registry.roster(),meter);
}

export function joint(input:Ingested|Ingested[],values:Joint[]){
  const inputs=Array.isArray(input)?input:[input];
  const map=collect(inputs);
  const rows:JointResult[]=values.map(value=>{
    const slots=ordered(value,occupants(value,map,inputs),inputs);
    session(value,slots[0],slots[1]);
    return review(value,slots,inputs);
  });
  return {registry:inputs[0].ledger.registry.fingerprint,
    inputs:inputs.map((value,index)=>({index,bytes:value.bytes,sha256:value.sha256})),pairs:rows};
}

export function spans(input:Ingested|Ingested[],values:Joint[]){
  const report=joint(input,values);
  return {registry:report.registry,inputs:report.inputs,pairs:report.pairs.map(row=>({
    id:row.id,state:row.state,complete:row.complete,spans:row.spans,determined:row.determined,
    review:row.review,awaiting:row.awaiting,missing:row.missing,evidenceNeeded:row.evidenceNeeded,
    originals:row.originals
  }))};
}

export const jointReview=joint;
