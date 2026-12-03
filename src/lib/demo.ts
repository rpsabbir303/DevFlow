import type { Collection, Entity } from '@/types/models'
const people = ['Ayesha Rahman','Nabil Ahmed','Farhan Islam','Tania Chowdhury']
const clients = ['Northstar Studio','Meridian Health','Atlas Commerce','BluePeak Labs']
const projects = ['Website redesign','Patient companion app','Commerce platform','Analytics dashboard']
export const demoRows: Record<Collection, Entity[]> = {
  clients: clients.map((name,i)=>({id:`CL-${i+1}`,name,company_name:name,email:`contact${i+1}@example.com`,phone:'+880 1700 000000',status:i===3?'ARCHIVED':'ACTIVE',created_at:'2026-11-12'})),
  projects: projects.map((name,i)=>({id:`PR-${i+1}`,name,code:`DEV-${100+i}`,client_name:clients[i],type:i===1?'Mobile app':'Web development',status:['ACTIVE','ACTIVE','PLANNING','ON_HOLD'][i],progress:[72,54,18,42][i],due_date:'2026-12-22'})),
  profiles: people.map((name,i)=>({id:`US-${i+1}`,full_name:name,email:`${name.toLowerCase().replace(' ','.')}@devflow.local`,job_title:i===0?'Frontend Engineer':'Software Engineer',status:'ACTIVE',role:'DEVELOPER'})),
  tasks: Array.from({length:12},(_,i)=>({id:`TSK-${1001+i}`,title:['Build onboarding flow','Integrate payment API','Polish mobile navigation','Resolve login issue','Design analytics widgets','Write deployment guide'][i%6],project_name:projects[i%4],client_name:clients[i%4],assignee_name:people[i%4],status:['BACKLOG','ASSIGNED','IN_PROGRESS','SUBMITTED_FOR_REVIEW','REVISION_REQUIRED','APPROVED'][i%6],priority:['LOW','MEDIUM','HIGH','URGENT'][i%4],deadline:`2026-12-${String(5+i).padStart(2,'0')}`,estimated_hours:8+i,actual_hours:i*2})),
  submissions: Array.from({length:5},(_,i)=>({id:`SUB-${i+1}`,title:`Work submission ${i+1}`,task_title:`Task ${i+1}`,developer_name:people[i%4],status:['PENDING_VERIFICATION','APPROVED','REVISION_REQUIRED','REJECTED','PENDING_VERIFICATION'][i],work_date:'2026-12-02',hours:4+i})),
  completed_work: Array.from({length:4},(_,i)=>({id:`WRK-${i+1}`,title:`Completed work ${i+1}`,client_name:clients[i],project_name:projects[i],developer_name:people[i],status:'PENDING_VERIFICATION',work_date:'2026-12-01',hours:3+i})),
  time_entries: Array.from({length:6},(_,i)=>({id:`TIM-${i+1}`,task_title:`Task ${i+1}`,project_name:projects[i%4],work_date:'2026-12-02',duration_minutes:90+i*20,notes:'Implementation and testing'})),
  reports: Array.from({length:3},(_,i)=>({id:`RPT-${i+1}`,title:`November 2026 · ${clients[i]}`,client_name:clients[i],period:'2026-11',version:1,status:'GENERATED',created_at:'2026-12-01'})),
  notifications: Array.from({length:5},(_,i)=>({id:`NTF-${i+1}`,title:['Task assigned','Review requested','Work approved','Deadline approaching','Report generated'][i],message:'A recent update needs your attention.',read_at:i>1?'2026-12-02':null,created_at:'2026-12-02'})),
  activity_logs: Array.from({length:6},(_,i)=>({id:`LOG-${i+1}`,actor_name:people[i%4],action:['Created','Updated','Submitted','Reviewed'][i%4],entity_type:['Task','Project','Submission'][i%3],entity_id:`REC-${i+1}`,created_at:'2026-12-02 14:30'})),
}
