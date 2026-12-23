'use strict';
const byId = id => document.getElementById(id);
const bucket = 'foldway-files';
let fileLimit = 50000000;
let searchTerm = '';
let historyCursor = null;
let account = null;
let registration = false;
let refreshSession = null;
let listVersion = 0;
let files = [];
let pendingDelete = null;
let transfer = null;
let uploading = false;
const encoder = new TextEncoder();

function notice(id, message = '', error = false) {
  const node = byId(id);
  node.textContent = message;
  node.classList.toggle('error', error);
}
function setMode(create) {
  registration = create;
  byId('signin-tab').setAttribute('aria-pressed', String(!create));
  byId('signup-tab').setAttribute('aria-pressed', String(create));
  byId('auth-title').textContent = create ? 'Create your drive' : 'Welcome back';
  byId('auth-sub').textContent = create ? 'Choose a username and password to get started.' : 'Sign in to open your private drive.';
  byId('submit').textContent = create ? 'Create account' : 'Sign in';
  byId('password').autocomplete = create ? 'new-password' : 'current-password';
  byId('pass-tip').hidden = byId('signup-note').hidden = !create;
  byId('forgot').hidden = create;
  notice('auth-status');
}
function resetAccount() {
  account = null;
  searchTerm=''; historyCursor=null;
  byId('history').open=byId('security').open=false;
  byId('current-password').value='';byId('new-code').textContent='';byId('new-code').hidden=true;
  byId('events').replaceChildren(); notice('issue-status');notice('history-status');
  listVersion++;
  files = [];
  transfer?.abort();
  transfer = null;
  uploading = false;
  pendingDelete = null;
  if (byId('confirm').open) byId('confirm').close();
  byId('search').value = '';
  byId('file-list').replaceChildren();
  byId('progress-wrap').hidden = true;
  byId('choose').disabled = false;
  byId('submit').disabled = false;
  byId('username').value = '';
  byId('password').value = '';
  byId('password').type = 'password';
  byId('show-pass').setAttribute('aria-label', 'Show password');
  byId('account-name').textContent = '';
  byId('drive').hidden = byId('logout').hidden = true;
  byId('auth').hidden = byId('mast-info').hidden = false;
  notice('drive-status');
  setMode(false);
}
async function responseError(response, fallback) {
  const body = await response.json().catch(() => ({}));
  return new Error(body.message || body.msg || body.error_description || fallback);
}
async function jsonCall(route, data) {
  const res = await fetch(CLOUD_URL + route, {method:'POST', headers:{apikey:PUBLISHABLE_KEY, 'Content-Type':'application/json'}, body:JSON.stringify(data), cache:'no-store'});
  if (!res.ok) throw await responseError(res, 'Could not complete your request. Try again.');
  return res.json();
}
function storeSession(result) {
  return {id:result.user.id, name:result.user.email.split('@')[0], access:result.access_token,
    refresh:result.refresh_token, expires:Date.now() + result.expires_in * 1000};
}
async function tokenFor(owner) {
  if (!owner || owner !== account) throw new Error('Sign in to continue.');
  if (owner.expires > Date.now() + 45000) return owner.access;
  if (refreshSession?.owner !== owner) {
    const promise = jsonCall('/auth/v1/token?grant_type=refresh_token', {refresh_token:owner.refresh})
      .then(result => { if (owner !== account) throw new Error('Sign in to continue.'); Object.assign(owner, storeSession(result)); return owner.access; })
      .catch(error => { if (owner === account && /expired|invalid.*refresh|refresh.token.*not found/i.test(error.message)) {
        resetAccount(); notice('auth-status', 'Your session ended. Sign in again.', true); } throw error; })
      .finally(() => { if (refreshSession?.owner === owner) refreshSession = null; });
    refreshSession = {owner, promise};
  }
  return refreshSession.promise;
}
async function gateway(op,args={},owner=null) {
  const headers={apikey:PUBLISHABLE_KEY,'Content-Type':'application/json'};
  if(owner)headers.Authorization='Bearer '+await tokenFor(owner);
  const res=await fetch(CLOUD_URL+'/functions/v1/foldway-drive',{method:'POST',headers,cache:'no-store',body:JSON.stringify({op,args})});
  if(!res.ok){
    const error=await responseError(res,'Action failed. Please try again.');
    if(owner&&account===owner&&res.status===401){resetAccount();notice('auth-status',error.message,true);}
    throw error;
  }
  if(owner && owner!==account)throw new Error('Session changed.');
  return op==='download'?res:res.json();
}
function bytes(n) {
  if (!Number.isFinite(n)) return 'Unknown size';
  if (n < 1000) return n + ' B';
  if (n < 1000000) return (n/1000).toLocaleString(undefined,{maximumFractionDigits:1})+' KB';
  return (n/1000000).toLocaleString(undefined,{maximumFractionDigits:1})+' MB';
}
const icons = {download:'M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
  remove:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7'};
function iconButton(type, label, callback) {
  const button = document.createElement('button'); button.className='file-action';
  button.title=label; button.setAttribute('aria-label',label);
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true');
  const path = document.createElementNS(svg.namespaceURI,'path'); path.setAttribute('d',icons[type]);
  svg.append(path); button.append(svg); button.addEventListener('click',()=>callback(button)); return button;
}
function textElement(tag, text, className) {
  const e=document.createElement(tag); e.textContent=text; if(className)e.className=className; return e;
}
function renderFiles() {
  const search=searchTerm.toLowerCase();
  const visible=files.filter(f=>f.title.toLowerCase().includes(search));
  byId('count').textContent=String(files.length);
  const list=byId('file-list'); list.replaceChildren();
  if (!visible.length) { list.append(textElement('p', search ? 'No files match your search.' : 'Your drive is empty. Upload a file to see it here.', 'empty')); return; }
  const frag=document.createDocumentFragment();
  for (const file of visible) {
    const row=document.createElement('div'); row.className='file-row';
    const ext=file.title.match(/\.([a-z\d]{1,8})$/i)?.[1];
    const info=document.createElement('div'); info.className='file-text';
    const date=new Date(file.created_at);
    info.append(textElement('strong',file.title),textElement('small',bytes(file.metadata?.size) + (Number.isNaN(date.getTime()) ? '' : ' · '+date.toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'}))));
    row.append(textElement('span',(ext || 'FILE').slice(0,4).toUpperCase(),'file-glyph'),info,
      iconButton('download','Download '+file.title,b=>downloadFile(file,b)),
      iconButton('remove','Delete '+file.title,()=>{pendingDelete=file; byId('confirm-name').textContent='Permanently remove “'+file.title+'” from your drive?'; byId('confirm').showModal();}));
    frag.append(row);
  }
  list.append(frag);
}
async function listFiles(owner,reason='') {
  const version=++listVersion;
  const state=await gateway('list',{reason},owner);
  if(version!==listVersion||owner!==account)return;
  files=state.files;fileLimit=state.maxBytes;
  byId('slots').max=state.maxFiles;byId('slots').value=state.used+state.pending;
  byId('slot-label').textContent=state.used+' of '+state.maxFiles+' files'+(state.pending?' · '+state.pending+' uploading':'');
  byId('slot-detail').textContent=state.used>=state.maxFiles?'Drive full. Delete a file to free a slot.':'Up to '+bytes(fileLimit)+' per file';
  byId('recovery-state').textContent=state.hasRecovery?'A recovery code is active. Generating a new code replaces it.':'Generate a one-time code now and keep it in your password manager. You’ll need it if you forget your password.';
  renderFiles();
}
async function reload(reason='') {
  const owner=account; if(!owner)return;
  try { await listFiles(owner,reason); if(byId('history').open)await loadHistory(false); }
  catch(e){if(account===owner)notice('drive-status','Could not load your files. '+e.message,true);}
}
function uploadBody(owner, file, token, key) {
  return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest(); transfer=xhr;
    xhr.open('POST',CLOUD_URL+'/storage/v1/object/'+bucket+'/'+owner.id+'/'+key);
    xhr.setRequestHeader('apikey',PUBLISHABLE_KEY); xhr.setRequestHeader('Authorization','Bearer '+token);
    xhr.setRequestHeader('Content-Type','application/octet-stream'); xhr.setRequestHeader('x-upsert','false');
    xhr.upload.onprogress=e=>{if(e.lengthComputable && account===owner)byId('progress').value=Math.round(100*e.loaded/e.total);};
    xhr.onload=()=>{if(xhr.status>=200&&xhr.status<300){resolve();return;}let detail='Upload failed ('+xhr.status+').';try{detail=JSON.parse(xhr.responseText).message||detail;}catch{}reject(new Error(detail));};
    xhr.onerror=()=>reject(new Error('Connection interrupted. Refresh your file list before retrying.'));
    xhr.onabort=()=>reject(new Error('Upload cancelled.')); xhr.send(file);
  });
}
async function upload(selection) {
  if(uploading || !account || !selection.length)return;
  const owner=account, errors=[]; let completed=0;
  uploading=true; byId('choose').disabled=true; byId('progress-wrap').hidden=false; notice('drive-status');
  try {
    for(const [i,file] of Array.from(selection).entries()) {
      if(account!==owner)break;

      byId('progress-label').textContent='Uploading '+(i+1)+' of '+selection.length+' · '+file.name; byId('progress').value=0;
      let key='';
      try{
        const reserve=await gateway('reserve',{title:file.name,size:file.size},owner); key=reserve.key;
        const token=await tokenFor(owner); await uploadBody(owner,file,token,key);
        await gateway('finish',{key},owner);completed++;
      }catch(e){
        if(key && account===owner) {
          try { await gateway('cancel',{key},owner); } catch { /* A refresh reconciles interrupted transfers. */ }
        }
        errors.push(file.name+' — '+e.message);
      }
    }
  } finally {
    if(account===owner){
      transfer=null; uploading=false; byId('choose').disabled=false; byId('progress-wrap').hidden=true;
      const msg=completed ? 'Uploaded '+completed+' '+(completed===1?'file.':'files.') : '';
      notice('drive-status',[msg,...errors].filter(Boolean).join(' '),errors.length>0); await reload();
    }
  }
}
async function downloadFile(file,button) {
  const owner=account; button.disabled=true;notice('drive-status');
  try {const res=await gateway('download',{id:file.id},owner);
    const blob=await res.blob(); if(owner!==account)return;
    const url=URL.createObjectURL(new Blob([blob],{type:'application/octet-stream'})); const link=document.createElement('a');
    link.href=url;link.download=file.title;document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
  }catch(e){if(account===owner)notice('drive-status','Download failed. '+e.message,true);}
  finally{button.disabled=false;}
}
byId('account-form').addEventListener('submit',async e=>{
  e.preventDefault();const username=byId('username').value.trim().toLowerCase(), password=byId('password').value;
  if(!/^[a-z0-9_]{3,32}$/.test(username)){notice('auth-status','Use 3–32 letters, numbers or underscores for your username.',true);return;}
  if(registration&&(password.length<12||encoder.encode(password).length>72)){notice('auth-status','Use at least 12 characters and at most 72 bytes for your password.',true);return;}
  byId('submit').disabled=byId('signin-tab').disabled=byId('signup-tab').disabled=true;
  notice('auth-status',registration?'Creating your account…':'Signing in…');
  try {
    if(registration){await jsonCall('/functions/v1/foldway-register',{username,password});setMode(false);notice('auth-status','Account created. Signing in…');}
    account=storeSession(await gateway('login',{username,password}));
    byId('password').value='';byId('auth').hidden=byId('mast-info').hidden=true;byId('drive').hidden=byId('logout').hidden=false;
    byId('account-name').textContent='@'+account.name; byId('file-list').replaceChildren(textElement('p','Loading your files…','empty')); byId('count').textContent='';
    notice('auth-status'); await reload('open');
  } catch(error){notice('auth-status',error instanceof TypeError ? 'Could not connect. Check your internet connection and open Foldway in a web browser.' : error.message==='Invalid login credentials'?'Check your username and password and try again.':error.message,true);}
  finally{byId('submit').disabled=byId('signin-tab').disabled=byId('signup-tab').disabled=false;}
});
byId('signin-tab').onclick=()=>setMode(false);byId('signup-tab').onclick=()=>setMode(true);
byId('show-pass').onclick=()=>{const p=byId('password');p.type=p.type==='password'?'text':'password';byId('show-pass').setAttribute('aria-label',p.type==='password'?'Show password':'Hide password');};
byId('logout').onclick=async()=>{const owner=account;resetAccount();if(owner)try{await fetch(CLOUD_URL+'/auth/v1/logout?scope=local',{method:'POST',headers:{apikey:PUBLISHABLE_KEY,Authorization:'Bearer '+owner.access}});}catch{}};
byId('refresh').onclick=()=>{notice('drive-status');reload('refresh');};
byId('search-form').onsubmit=async e=>{e.preventDefault();const owner=account;if(!owner)return;searchTerm=byId('search').value.trim();renderFiles();
  if(searchTerm)try{await gateway('search',{term:searchTerm},owner);if(byId('history').open)await loadHistory(false);}catch(e){if(account===owner)notice('drive-status',e.message,true);}
};
byId('search').oninput=()=>{if(!byId('search').value){searchTerm='';renderFiles();}};
byId('choose').onclick=()=>byId('picker').click();byId('picker').onchange=e=>{const selected=Array.from(e.target.files);e.target.value='';upload(selected);};
const drop=byId('drop');for(const event of ['dragover','drop'])window.addEventListener(event,e=>e.preventDefault());
drop.ondragover=e=>{e.preventDefault();drop.classList.add('active');};drop.ondragleave=()=>drop.classList.remove('active');drop.ondrop=e=>{e.preventDefault();drop.classList.remove('active');upload(Array.from(e.dataTransfer.files));};
byId('cancel-delete').onclick=()=>byId('confirm').close();byId('confirm').addEventListener('close',()=>{pendingDelete=null;});
byId('do-delete').onclick=async()=>{const owner=account,file=pendingDelete;if(!file||!owner)return;byId('confirm').close();
  try{await gateway('delete',{id:file.id},owner);
    if(owner===account){notice('drive-status','File deleted.');await reload();}
  }catch(e){if(owner===account)notice('drive-status',e.message,true);}
};
let activityRequest=0;
async function loadHistory(append) {
  const owner=account;if(!owner)return;
  const version=++activityRequest;byId('more-events').disabled=true;
  try{
    const rows=await gateway('activity',append?{before:historyCursor}:{},owner);
    if(account!==owner||version!==activityRequest)return;
    const list=byId('events');if(!append)list.replaceChildren();
    for(const event of rows){
      const item=document.createElement('li');
      item.append(textElement('strong',event.action),textElement('time',new Date(event.at).toLocaleString()));
      if(event.detail)item.append(textElement('span',event.detail+(event.bytes!=null?' · '+bytes(event.bytes):'')));
      list.append(item);
    }
    historyCursor=rows.at(-1)?.id;byId('more-events').hidden=rows.length<30;
    notice('history-status',list.children.length?'':'No account activity yet.');
  }catch(e){if(owner===account)notice('history-status',e.message,true);}
  finally{if(version===activityRequest)byId('more-events').disabled=false;}
}
byId('history').ontoggle=()=>{if(byId('history').open)loadHistory(false);};
byId('more-events').onclick=()=>loadHistory(true);
byId('security').ontoggle=()=>{if(!byId('security').open){byId('new-code').textContent='';byId('new-code').hidden=true;byId('current-password').value='';notice('issue-status');}};
byId('recovery-issue').onsubmit=async e=>{
  e.preventDefault();const owner=account,button=e.submitter;button.disabled=true;
  try{const r=await gateway('issueRecovery',{password:byId('current-password').value},owner);
    if(owner!==account)return;byId('new-code').textContent=r.code;byId('new-code').hidden=false;
    notice('issue-status','Save this code now. It is shown once and can reset your password.');await reload();}
  catch(error){if(owner===account)notice('issue-status',error.message,true);}
  finally{byId('current-password').value='';button.disabled=false;}
};
byId('forgot').onclick=()=>{byId('reset-form').reset();byId('reset-user').value=byId('username').value;notice('reset-status');byId('reset-dialog').showModal();};
byId('reset-cancel').onclick=()=>byId('reset-dialog').close();
byId('reset-dialog').onclose=()=>byId('reset-form').reset();
byId('reset-form').onsubmit=async e=>{
  e.preventDefault();const n=byId('reset-user').value.trim().toLowerCase();byId('reset-submit').disabled=true;
  try{await gateway('recover',{username:n,code:byId('reset-code').value,password:byId('new-password').value});
    byId('reset-dialog').close();setMode(false);byId('username').value=n;
    notice('auth-status','Password reset. Sign in with your new password and generate a fresh recovery code.');}
  catch(err){notice('reset-status',err.message,true);}finally{byId('reset-submit').disabled=false;}
};
let installPrompt=null;
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
if(window.matchMedia('(display-mode: standalone)').matches||navigator.standalone)byId('install').hidden=true;
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installPrompt=e;});
window.addEventListener('appinstalled',()=>{byId('install').hidden=true;installPrompt=null;});
byId('install').onclick=async()=>{if(!installPrompt){byId('install-dialog').showModal();return;}const prompt=installPrompt;installPrompt=null;await prompt.prompt();};
byId('install-close').onclick=()=>byId('install-dialog').close();
