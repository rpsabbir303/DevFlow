export type TimerState={state:'RUNNING'|'PAUSED'|'STOPPED';segment_started_at:string|null;accumulated_seconds:number}
export function elapsedSeconds(timer:TimerState|null,nowMs:number):number{
  if(!timer)return 0
  const active=timer.state==='RUNNING'&&timer.segment_started_at?Math.max(0,Math.floor((nowMs-new Date(timer.segment_started_at).getTime())/1000)):0
  return timer.accumulated_seconds+active
}
