const base = Deno.env.get("SUPABASE_URL")!;
const adminKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default;
const publicKey = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}").default || Deno.env.get("SUPABASE_ANON_KEY")!;
const admin = {apikey: adminKey, ...(adminKey.startsWith("eyJ") ? {Authorization:"Bearer "+adminKey} : {})};
const cors = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"authorization, apikey, content-type","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
class Failure extends Error { constructor(public status:number, message:string){super(message);} }
const response=(data:unknown,status=200)=>Response.json(data,{status,headers:cors});
async function rpc(name:string, body:unknown){
  const r=await fetch(base+"/rest/v1/rpc/"+name,{method:"POST",headers:{...admin,"Content-Type":"application/json"},body:JSON.stringify(body)});
  if(!r.ok){console.error("Database operation failed",name,r.status); throw new Failure(503,"Drive service temporarily unavailable.");}
  const result=await r.json();
  if(result?.error)throw new Failure(result.status || 400,result.error);
  return result;
}
async function passwordLogin(username:string,password:string){
  return fetch(base+"/auth/v1/token?grant_type=password",{method:"POST",headers:{apikey:publicKey,"Content-Type":"application/json"},
    body:JSON.stringify({email:username+"@accounts.foldway.invalid",password})});
}
const usernameOk=(v:unknown)=>typeof v==="string" && /^[a-z0-9_]{3,32}$/.test(v);
const passwordOk=(v:unknown)=>typeof v==="string" && v.length>=12 && new TextEncoder().encode(v).length<=72;
const digest=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,"0")).join("");
const fileId=(id:unknown)=>typeof id==="string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
async function getIdentity(req:Request) {
  const authorization=req.headers.get("Authorization") || "";
  if(!authorization.startsWith("Bearer "))throw new Failure(401,"Sign in to continue.");
  const r=await fetch(base+"/auth/v1/user",{headers:{apikey:publicKey,Authorization:authorization}});
  if(!r.ok)throw new Failure(r.status>=500?503:401,"Your session is unavailable. Sign in again.");
  const user=await r.json();
  const part=authorization.slice(7).split(".")[1];
  const session=JSON.parse(atob(part.replaceAll("-","+").replaceAll("_","/"))).session_id;
  if(!fileId(session)||!await rpc("fw_session_active",{u:user.id,s:session}))throw new Failure(401,"Your session ended. Sign in again.");
  return user;
}
async function readInput(req:Request) {
  if(!req.headers.get("content-type")?.includes("application/json"))throw new Failure(415,"Use the app form.");
  const reader=req.body?.getReader(); if(!reader)throw new Failure(400,"Missing request.");
  const decoder=new TextDecoder();let length=0,raw="";
  while(true){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>8192){await reader.cancel();throw new Failure(413,"Form is too large.");}raw+=decoder.decode(value,{stream:true});}
  try{return JSON.parse(raw+decoder.decode());}catch{throw new Failure(400,"Invalid form.");}
}
Deno.serve(async req=>{
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
  if(req.method!=="POST")return response({message:"Use the app."},405);
  try{
    const input=await readInput(req);
    const op=input?.op, args=input?.args || {};
    if(op==="login"){
      if(!usernameOk(args.username)||typeof args.password!=="string")throw new Failure(400,"Check your username and password.");
      const r=await passwordLogin(args.username,args.password);
      if(!r.ok){
        if(r.status===400||r.status===401)await rpc("fw_account",{op:"loginFailed",n:args.username});
        throw new Failure(r.status===429?429:401,r.status===429?"Too many attempts. Try again later.":"Check your username and password.");
      }
      return response(await r.json());
    }
    if(op==="recover"){
      if(!usernameOk(args.username)||!passwordOk(args.password))throw new Failure(400,"Check your username and use a password of 12–72 bytes, with at least 12 characters.");
      const code=String(args.code||"").replace(/[ -]/g,"").toUpperCase();
      if(!/^[A-F0-9]{48}$/.test(code))throw new Failure(400,"Check your recovery code.");
      const claimed=await rpc("fw_account",{op:"claim",n:args.username,h:await digest(code)});
      if(!claimed.user)throw new Failure(400,"That username and recovery code could not be verified.");
      const changed=await fetch(base+"/auth/v1/admin/users/"+claimed.user,{method:"PUT",headers:{...admin,"Content-Type":"application/json"},body:JSON.stringify({password:args.password})});
      if(!changed.ok){
        await rpc("fw_account",{op:"release",n:args.username,ticket:claimed.ticket});
        throw new Failure(400,"Password update failed. Try a different password.");
      }
      await rpc("fw_account",{op:"consume",n:args.username,ticket:claimed.ticket});
      return response({ok:true});
    }
    const user=await getIdentity(req);
    const drive=(op:string,args:unknown={})=>rpc("fw_drive",{u:user.id,op,args});
    if(op==="issueRecovery"){
      if(typeof args.password!=="string")throw new Failure(400,"Enter your current password.");
      const username=user.email.split("@")[0];
      const proof=await passwordLogin(username,args.password);
      if(!proof.ok)throw new Failure(403,"Check your current password.");
      const proofSession=await proof.json();
      if(proofSession.user?.id!==user.id)throw new Failure(403,"Could not confirm your identity.");
      await fetch(base+"/auth/v1/logout?scope=local",{method:"POST",headers:{apikey:publicKey,Authorization:"Bearer "+proofSession.access_token}});
      const code=Array.from(crypto.getRandomValues(new Uint8Array(24)),b=>b.toString(16).padStart(2,"0")).join("").toUpperCase();
      await rpc("fw_account",{op:"issue",n:username,h:await digest(code)});
      return response({code:code.match(/.{1,6}/g)!.join("-")});
    }
    if(op==="download"||op==="delete"){
      if(!fileId(args.id))throw new Failure(400,"Invalid file.");
      const file=await drive(op==="delete"?"remove":"lookup",{id:args.id});
      const root=base+"/storage/v1/object/";
      if(op==="delete"){
        const r=await fetch(root+"foldway-files",{method:"DELETE",headers:{...admin,"Content-Type":"application/json"},body:JSON.stringify({prefixes:[file.key]})});
        if(!r.ok)throw new Failure(503,"Deletion could not finish. Refresh and retry.");
        await drive("deleteComplete");return response({ok:true});
      }
      const r=await fetch(root+"authenticated/foldway-files/"+file.key,{headers:admin});
      if(!r.ok)throw new Failure(404,"File unavailable.");
      await drive("download",{id:args.id});
      return new Response(r.body,{headers:{...cors,"Content-Type":"application/octet-stream","Content-Disposition":"attachment"}});
    }
    if(op==="reserve" && (!Number.isSafeInteger(args.size)||args.size<0||typeof args.title!=="string"||!args.title.trim()))throw new Failure(400,"Invalid file details.");
    if((op==="finish"||op==="cancel")&&(typeof args.key!=="string"||!/^[A-Za-z0-9_-]{38,760}$/.test(args.key)))throw new Failure(400,"Invalid upload.");
    if(op==="activity" && args.before!=null && !/^[0-9]{1,18}$/.test(String(args.before)))throw new Failure(400,"Invalid page.");
    if(op==="search" && typeof args.term!=="string")throw new Failure(400,"Enter a search term.");
    if(["list","reserve","finish","cancel","activity","search"].includes(op))return response(await drive(op,args));
    throw new Failure(400,"Unknown action.");
  }catch(e){return response({message:e instanceof Failure?e.message:"Could not complete this action. Refresh and try again."},e instanceof Failure?e.status:503);}
});
