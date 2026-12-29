import {rebuild} from './plan.js'
const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, content-type, apikey, x-client-info','Access-Control-Allow-Methods':'POST, OPTIONS','Cache-Control':'no-store'}
function send(body:unknown,status=200){return Response.json(body,{headers,status})}
async function rpc(base:string,key:string,auth:string,fn:string,body:unknown){
 const r=await fetch(base+'/rest/v1/rpc/'+fn,{method:'POST',headers:{apikey:key,Authorization:auth,'Content-Type':'application/json'},body:JSON.stringify(body)})
 if(!r.ok)throw Error(fn+' '+r.status)
 return await r.json()
}
Deno.serve(async req=>{
 if(req.method==='OPTIONS')return new Response('ok',{headers})
 const auth=req.headers.get('Authorization')||''
 if(req.method!=='POST'||!auth.startsWith('Bearer '))return send({error:'未登入'},401)
 const read=(fn:string,b:unknown)=>rpc('https://mpjodqxnkshqlbvnixkv.supabase.co','sb_publishable_XK7nIB6AS8q7KWhr5SLPjA_UiBIN70Q',auth,fn,b)
 try{
  const profile=await read('evaluation_my_profile',{}).catch(()=>null)
  if(!['manager','developer','service_supervisor'].includes(profile?.role))return send({error:'請重新登入評鑑系統並確認權限'},403)
  const {action,year,target,items}=await req.json()
  if(!Number.isInteger(year)||year<2000||year>2200||!['worker','employer'].includes(target)||!['list','book','preview','roster'].includes(action))return send({error:'資料格式有誤'},400)
  let rows=[]
  if(action==='book'||action==='preview'){
   if(!Array.isArray(items)||items.length<1||items.length>12000)return send({error:'請縮小篩選範圍'},400)
   const ids=[...new Set(items.map(x=>x.id))]
   for(let i=0;i<ids.length;i+=250){
    const data=await read('evaluation_calendar_source',{ids:ids.slice(i,i+250)})
    rows.push(...rebuild(data,items,year,target))
   }
  }
  const key=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const roster_data=await read('evaluation_visit_roster',{})
  if(!roster_data)throw Error('roster not ready')
  const result=await rpc(Deno.env.get('SUPABASE_URL')!,key,'Bearer '+key,'visit_watch_sync',{roster_data,p:{action,year,target,items:rows,actor:profile.displayName,email:profile.email}})
  return send({...result,stale:(items?.length||0)-rows.length})
 }catch(e){console.error('visit sync',e instanceof Error?e.message.slice(0,70):'error');return send({error:'行事曆未完成同步，請重新整理確認'},503)}
})
