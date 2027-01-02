import { z } from "zod";
import { sameGoalTarget, AgentGoalNotIssuedError, agentGoalResultSchema, nativeGoalSchema, agentGoalInputSchema, type AgentGoalInput, type GoalTarget } from "./agent-goal.js";
import { claudeCurrentGoalSchema, claudeGoalHistorySchema, type ClaudeGoalObservation } from "./harnesses/claude-goal.js";
import {grokCurrentGoalSchema} from './harnesses/grok-goal.js';
import { openCodeCurrentGoalSchema } from "./harnesses/acp-goal.js";
import type { AgentHarness } from "./harness-table.js";
export const agentGoalNativeResultSchema = agentGoalResultSchema.extend({
  schema: z.literal("aiterm.agent-goal-result.v2"),
  goal: z.discriminatedUnion("kind", [
    z.object({kind:z.literal("codex-cli"),native:nativeGoalSchema}).strict(),claudeCurrentGoalSchema,grokCurrentGoalSchema,openCodeCurrentGoalSchema,
  ]).nullable().optional(), native_history:claudeGoalHistorySchema.optional(),
}).strict();
export const agentGoalWireResultSchema = z.discriminatedUnion("schema", [agentGoalResultSchema, agentGoalNativeResultSchema]);
// MCP requires an object root. Validate the tagged branches as well as the
// advertised property shape; Codex v1 remains byte-compatible.
export const agentGoalOutputSchema = agentGoalResultSchema.extend({
  schema:z.enum(["aiterm.agent-goal-result.v1","aiterm.agent-goal-result.v2"]),
  goal:z.union([nativeGoalSchema,agentGoalNativeResultSchema.shape.goal.unwrap().unwrap()]).nullable().optional(),
  native_history:claudeGoalHistorySchema.optional(),
}).superRefine((value, context)=>{
  const parsed=agentGoalWireResultSchema.safeParse(value);
  if(!parsed.success){for(const issue of parsed.error.issues)context.addIssue({...issue});return;}
  if(value.schema==="aiterm.agent-goal-result.v2"&&value.goal&&"kind" in value.goal&&value.goal.kind!==value.harness)
    context.addIssue({code:"custom",path:["goal"],message:"native goal kind must match bound harness"});
});
export type AgentGoalWireResult = z.infer<typeof agentGoalWireResultSchema>;
export async function manageGrokAgentGoal(input:AgentGoalInput,runtime:{
  resolve():GoalTarget|null|Promise<GoalTarget|null>;
  read(target:GoalTarget):Promise<{current:z.infer<typeof grokCurrentGoalSchema>|null}>;
  canClear?(target:GoalTarget):boolean;
  clear?(target:GoalTarget,before:z.infer<typeof grokCurrentGoalSchema>):Promise<void>;
},origin:"user"|"automatic"="automatic"):Promise<z.infer<typeof agentGoalNativeResultSchema>>{
  input=agentGoalInputSchema.parse(input);
  const result:z.infer<typeof agentGoalNativeResultSchema>={schema:'aiterm.agent-goal-result.v2',session_id:input.session_id,launch_id:input.launch_id,harness:'grok-cli',binding:null,
    availability:'unavailable',capabilities:{inspect:false,create:false,edit:false,pause:false,resume:false,clear:false},outcome:'unavailable',mutation:input.action==='inspect'?'not_requested':'not_issued',readback:'not_attempted',reason:'binding_unavailable',observed_at:new Date().toISOString()};
  let issued=false;
  const unavailable=()=>{delete result.goal;result.binding=null;result.availability='unavailable';for(const key of Object.keys(result.capabilities) as (keyof typeof result.capabilities)[])result.capabilities[key]=false;};
  try{
    const target=await runtime.resolve();
    if(!target||target.session_id!==input.session_id||target.launch_id!==input.launch_id||target.harness!=='grok-cli'||!target.vendor_session_id)return result;
    if(input.expected_thread_id!==undefined&&input.expected_thread_id!==target.vendor_session_id)return {...result,reason:'thread_binding_mismatch'};
    if(input.action!=='inspect'&&!(input.action==='clear'&&runtime.clear))return {...result,availability:'unsupported',outcome:'unsupported',reason:'native_goal_operation_unsupported'};
    if(input.action!=='inspect'&&origin!=='user')return {...result,outcome:'rejected',reason:'user_authorization_required'};
    if(input.action==='clear'&&(input.objective!==undefined||input.token_budget!==undefined))return {...result,outcome:'unsupported',reason:'native_goal_field_unsupported'};
    const observed=await runtime.read(target);
    const clearStatus=observed.current?.current_status;
    // inspect reads the saved state only, so clear there is a candidate; the clear action itself requires the fresh UI status.
    const freshPaused=clearStatus?.source==='/goal status'&&clearStatus.status==='UserPaused'&&clearStatus.phase==='Idle'&&runtime.canClear?.(target)===true;
    const ready=!!runtime.clear&&observed.current?.native.status==='user_paused'&&(input.action==='inspect'||freshPaused);
    Object.assign(result,{binding:{session_id:target.session_id,launch_id:target.launch_id,thread_id:target.vendor_session_id},availability:'available',capabilities:{...result.capabilities,inspect:true,clear:ready},goal:observed.current,outcome:'observed',readback:'confirmed',reason:'native_goal_observed'});
    if(input.action==='inspect')return agentGoalNativeResultSchema.parse(result);
    if(observed.current===null)return {...result,outcome:'rejected',reason:'goal_missing'};
    if(!ready)return {...result,outcome:'rejected',reason:'native_goal_clear_input_unconfirmed'};
    if(!sameGoalTarget(await runtime.resolve(),target)){unavailable();return {...result,outcome:'unavailable',reason:'generation_replaced'};}
    issued=true;delete result.goal;result.readback='not_attempted';
    try{await runtime.clear!(target,observed.current);}catch(error){
      if(!(error instanceof AgentGoalNotIssuedError))throw error;
      issued=false;unavailable();
      try{
        const fresh=await runtime.read(target);
        return {...result,goal:fresh.current,binding:{session_id:target.session_id,launch_id:target.launch_id,thread_id:target.vendor_session_id},availability:'available',capabilities:{...result.capabilities,inspect:true},outcome:error.outcome,mutation:'not_issued',readback:'confirmed',reason:error.reason};
      }catch{return {...result,outcome:error.outcome,mutation:'not_issued',readback:'failed',reason:error.reason};}
    }
    const after=await runtime.read(target);
    if(after.current!==null)throw Error('native_goal_clear_readback_unconfirmed');
    return agentGoalNativeResultSchema.parse({...result,goal:null,capabilities:{...result.capabilities,clear:false},outcome:'applied',mutation:'acknowledged',readback:'confirmed',reason:'native_goal_readback_confirmed',observed_at:new Date().toISOString()});
  }catch(error){
    unavailable();
    return {...result,outcome:issued?'outcome_unknown':'unavailable',mutation:issued?'outcome_unknown':result.mutation,reason:issued?'native_goal_mutation_unconfirmed':error instanceof AgentGoalNotIssuedError?error.reason:'native_goal_fresh_status_unavailable',readback:'failed'};
  }
}
type NativeGoalObservation<Goal> = { current: Goal|null|undefined; history?: ClaudeGoalObservation["history"] };
/** A change answers with the state the CLI showed after it, or with nothing; then `applied` decides on fresh reads. */
type NativeGoalChange<Goal> = Promise<void|NativeGoalObservation<Goal>>;
export interface NativeGoalRuntime<Goal> {
  harnesses: readonly AgentHarness[];
  resolve(): GoalTarget|null|Promise<GoalTarget|null>;
  /** current undefined = the CLI has not said whether there is a goal. */
  read(target: GoalTarget): Promise<NativeGoalObservation<Goal>>;
  clear?(target: GoalTarget): NativeGoalChange<Goal>;
  setObjective?(target: GoalTarget,objective:string,action:"create"|"edit"): NativeGoalChange<Goal>;
  pause?(target: GoalTarget): NativeGoalChange<Goal>;
  resume?(target: GoalTarget): NativeGoalChange<Goal>;
  applied?(input: AgentGoalInput,before:NativeGoalObservation<Goal>,after:NativeGoalObservation<Goal>): boolean;
  wait?(ms: number): Promise<void>;
}
export const manageClaudeAgentGoal = (input: AgentGoalInput, runtime: Omit<NativeGoalRuntime<z.infer<typeof claudeCurrentGoalSchema>>,"harnesses"|"applied">, origin: "user"|"automatic"="automatic") =>
  manageNativeGoal(input,{...runtime,harnesses:["claude-code","claude-machine"],
    applied:(wanted,before,after)=>wanted.action==="clear" ? after.current===null && (before.current===null || (after.history?.terminal==="cleared"&&after.history.native.condition===before.current?.native.condition)) : after.current?.phase==="active" && after.current.native.condition===wanted.objective,
  },origin);
export async function manageNativeGoal<Goal extends NonNullable<z.infer<typeof agentGoalNativeResultSchema>["goal"]>>(input: AgentGoalInput, runtime: NativeGoalRuntime<Goal>, origin: "user"|"automatic"="automatic"): Promise<z.infer<typeof agentGoalNativeResultSchema>> {
  input=agentGoalInputSchema.parse(input);
  const result:z.infer<typeof agentGoalNativeResultSchema>={schema:"aiterm.agent-goal-result.v2",session_id:input.session_id,launch_id:input.launch_id,harness:runtime.harnesses[0]!,binding:null,
    availability:"unavailable",capabilities:{inspect:false,create:false,edit:false,pause:false,resume:false,clear:false},
    field_capabilities:{create:{objective:false,token_budget:false},edit:{objective:false,token_budget:false,combined:false}},
    outcome:"unavailable",mutation:input.action==="inspect"?"not_requested":"not_issued",readback:"not_attempted",reason:"binding_unavailable",observed_at:new Date().toISOString()};
  let issued=false;
  try{
    const target=await runtime.resolve();
    if(!target||target.session_id!==input.session_id||target.launch_id!==input.launch_id||!runtime.harnesses.includes(target.harness)||!target.vendor_session_id)return result;
    result.harness=target.harness;
    if(input.expected_thread_id!==undefined&&input.expected_thread_id!==target.vendor_session_id)return {...result,reason:"thread_binding_mismatch"};
    const change={clear:runtime.clear,pause:runtime.pause,resume:runtime.resume,create:runtime.setObjective,edit:runtime.setObjective};
    if(input.action!=="inspect" && !change[input.action])return {...result,availability:"unsupported",outcome:"unsupported",reason:"native_goal_operation_unsupported"};
    if(input.action!=="inspect"&&origin!=="user")return {...result,outcome:"rejected",reason:"user_authorization_required"};
    const observed=await runtime.read(target);
    const snapshot = (value: NativeGoalObservation<Goal>) => ({...(value.current===undefined?{}:{goal:value.current}),...(value.history?{native_history:value.history}:{})});
    Object.assign(result,{availability:"available",capabilities:{...result.capabilities,inspect:true,clear:!!runtime.clear,pause:!!runtime.pause,resume:!!runtime.resume,create:!!runtime.setObjective,edit:!!runtime.setObjective},
      field_capabilities:{create:{objective:!!runtime.setObjective,token_budget:false},edit:{objective:!!runtime.setObjective,token_budget:false,combined:false}},
      binding:{session_id:target.session_id,launch_id:target.launch_id,thread_id:target.vendor_session_id},
      ...snapshot(observed),outcome:"observed",...(observed.current===undefined?{readback:"failed",reason:"native_goal_state_unread"}:{readback:"confirmed",reason:"native_goal_observed"}),observed_at:new Date().toISOString()});
    if(input.action==="inspect")return agentGoalNativeResultSchema.parse(result);
    if(input.token_budget!==undefined)return {...result,outcome:"unsupported",reason:"native_goal_field_unsupported"};
    if(input.action==="create"&&observed.current===undefined)return {...result,outcome:"rejected"};
    if(input.action==="create"&&observed.current!==null)return {...result,outcome:"rejected",reason:"goal_already_exists"};
    if(["edit","pause","resume"].includes(input.action)&&observed.current===null)return {...result,outcome:"rejected",reason:"goal_missing"};
    if(!sameGoalTarget(await runtime.resolve(),target))return {...result,availability:"unavailable",outcome:"unavailable",reason:"generation_replaced"};
    issued=true;delete result.goal;delete result.native_history;result.readback="not_attempted";
    let after:void|NativeGoalObservation<Goal>;
    try{after=input.action==="create"||input.action==="edit"?await runtime.setObjective!(target,input.objective!,input.action):await runtime[input.action]!(target);}catch(error){
      if(!(error instanceof AgentGoalNotIssuedError))throw error;
      issued=false;
      try{
        const fresh=await runtime.read(target);
        return {...result,...snapshot(fresh),outcome:error.outcome,mutation:"not_issued",readback:"confirmed",reason:error.reason};
      }catch{return {...result,outcome:error.outcome,mutation:"not_issued",readback:"failed",reason:error.reason};}
    }
    let matches=!!after;
    if(!after){
      const matched=(value:NativeGoalObservation<Goal>)=>runtime.applied?.(input,observed,value)===true;
      // Claude appends the new goal_status row shortly after it takes the command.
      const wait=runtime.wait??((ms:number)=>new Promise<void>(done=>setTimeout(done,ms)));
      after=await runtime.read(target);
      for(let polls=0;polls<40&&!matched(after);polls++){await wait(50);after=await runtime.read(target);}
      matches=matched(after);
    }
    return agentGoalNativeResultSchema.parse({...result,...snapshot(after),mutation:matches?"acknowledged":"outcome_unknown",outcome:matches?"applied":"outcome_unknown",readback:matches?"confirmed":"mismatch",reason:matches?"native_goal_readback_confirmed":"native_goal_changed_before_readback",observed_at:new Date().toISOString()});

  }catch(error){
    if(issued)return {...result,outcome:"outcome_unknown",mutation:"outcome_unknown",readback:"failed",reason:"native_goal_mutation_unconfirmed"};
    const reasons=new Set(["native_goal_status_input_unconfirmed","native_status_format_unavailable"]);
    const reason=error instanceof AgentGoalNotIssuedError?error.reason:error instanceof Error&&reasons.has(error.message)?error.message:"native_goal_fresh_status_unavailable";
    if(error instanceof AgentGoalNotIssuedError&&error.outcome==="unsupported")return {...result,availability:"unsupported",outcome:"unsupported",reason};
    return {...result,reason,readback:"failed"};
  }
}
