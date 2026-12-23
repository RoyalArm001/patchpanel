'use strict';
const tr=globalThis.RackI18n?.t||((text,...values)=>Array.isArray(text)?text.reduce((out,part,i)=>out+part+(i<values.length?values[i]:''),''):text);

const demoMode=!!globalThis.RackDemo?.enabled;
const editorWorkspace=RackWorkspaceLinks.isEditor(location.href),defaultWorkspaceView=RackWorkspaceLinks.defaultView(location.href);
const D=RackDomain, $=s=>document.querySelector(s), uid=()=>crypto.randomUUID?crypto.randomUUID():`id-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let state=D.empty(),revision=0,ready=false,dirty=false,saving=null,conflict=false,saveTimer,toastTimer,dialogSubmit=null;
let autoSaveEnabled=true,resetInProgress=false,mergedNeedsRender=false;
try{autoSaveEnabled=localStorage.getItem('rackmap-auto-save')!=='false';}catch{}
let filters={query:'',floor:'',rack:'',type:'',service:'',vlan:'',link:'',status:'',sort:'location'},page=0;
const localHost=/^(localhost$|127\.0\.0\.1$|\[::1\]$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname);
let storageMode=localHost?'shared':'personal',remoteConfig=null,modeBusy=false;
try{const preferred=localStorage.getItem('rackmap-storage-mode');if(['personal','shared'].includes(preferred))storageMode=preferred;}catch{}
const personal=()=>demoMode||storageMode==='personal';
let onboardingChoice=null,onboardingVisible=false;
try{const choice=localStorage.getItem('rackmap-workspace-choice');if(['personal','shared','account'].includes(choice)){onboardingChoice=choice;storageMode=choice;}}catch{}
if(!onboardingChoice)try{const choice=document.cookie.split(';').map(x=>x.trim()).find(x=>x.startsWith('mypatch_workspace='))?.split('=')[1];if(['personal','shared','account'].includes(choice)){onboardingChoice=choice;storageMode=choice;}}catch{}
if(demoMode){storageMode='personal';onboardingChoice='personal';}
function rememberWorkspace(){if(demoMode)return;try{localStorage.removeItem(AppReset.logoutKey);localStorage.setItem('rackmap-workspace-choice',storageMode);localStorage.setItem('rackmap-storage-mode',storageMode);}catch{}try{document.cookie=`mypatch_workspace=${storageMode}; Path=/; SameSite=Lax; Max-Age=15552000${location.protocol==='https:'?'; Secure':''}`;}catch{}}
async function restoreRememberedWorkspace(){
  if(onboardingChoice||AppReset.isLoggedOut())return;
  await AppReset.ensureSessionCleared();
  // The HttpOnly session can outlive browser preferences. Recover its workspace
  // without reading or storing the PIN, and never switch an explicit choice.
  const modes=storageMode==='account'?['account','shared']:['shared','account'];
  const unavailable=()=>Object.assign(new Error(tr('Մուտքի ստուգումը ժամանակավորապես անհասանելի է։ Կրկին փորձեք։')),{code:'AUTH_UNAVAILABLE'});
  const sessions=await Promise.allSettled(modes.map(async mode=>{
    const response=await fetch('/api/auth/session'+(mode==='account'?'?space=account':''),{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(8000)});
    if(response.status===401||response.status===404)return null;
    const result=await response.json();
    if(mode==='account'&&response.status===503&&result.code==='ACCOUNT_UNAVAILABLE')return null;
    if(!response.ok)throw unavailable();
    return result.user?.id?mode:null;
  }));
  if(onboardingChoice)return;
  const valid=sessions.filter(x=>x.status==='fulfilled'&&x.value).map(x=>x.value);
  if(!valid.length&&sessions.some(x=>x.status==='rejected'))throw unavailable();
  if(valid.length!==1)return;const restored=valid[0];
  storageMode=restored;onboardingChoice=restored;rememberWorkspace();
}
let welcomeStep='home',accountMethod='login',accountUserId='',accountReadOnly=false;
const accountMode=()=>storageMode==='account';
let authRequired=false,pinEnabled=false,accountEnabled=false;
let liveSessionId;try{liveSessionId=localStorage.getItem('rackmap-live-client');if(!/^[a-zA-Z0-9_-]{16,80}$/.test(liveSessionId||'')){liveSessionId=uid();localStorage.setItem('rackmap-live-client',liveSessionId);}}catch{liveSessionId=uid();}
const uiZoomSteps=[.7,.75,.8,.85,.9,.95,1,1.05,1.1];
let uiZoom=innerWidth<=760?1:.9;
try{const saved=Number(localStorage.getItem('rackmap-ui-zoom'));if(uiZoomSteps.includes(saved))uiZoom=saved;}catch{}
const zoomControls=document.createElement('div');zoomControls.className='zoom-controls';zoomControls.hidden=true;zoomControls.setAttribute('aria-label',tr('Էջի չափ'));zoomControls.innerHTML=`<button class="button" type="button" data-action="ui-zoom-out" aria-label="${tr('Փոքրացնել էջը')}">−</button><span id="uiZoomValue"></span><button class="button" type="button" data-action="ui-zoom-in" aria-label="${tr('Մեծացնել էջը')}">＋</button>`;$('#breadcrumb')?.after(zoomControls);
function updateZoomLabels(){zoomControls.setAttribute('aria-label',tr('Էջի չափ'));zoomControls.querySelector('[data-action=ui-zoom-out]').setAttribute('aria-label',tr('Փոքրացնել էջը'));zoomControls.querySelector('[data-action=ui-zoom-in]').setAttribute('aria-label',tr('Մեծացնել էջը'));}
window.addEventListener('rackmap-languagechange',updateZoomLabels);
function applyUiZoom(){document.documentElement.style.setProperty('--ui-zoom',String(uiZoom));const value=$('#uiZoomValue');if(value)value.textContent=Math.round(uiZoom*100)+'%';const outBtn=zoomControls.querySelector('[data-action=ui-zoom-out]');if(outBtn)outBtn.disabled=uiZoom<=uiZoomSteps[0]+0.001;const inBtn=zoomControls.querySelector('[data-action=ui-zoom-in]');if(inBtn)inBtn.disabled=uiZoom>=uiZoomSteps[uiZoomSteps.length-1]-0.001;}
function changeUiZoom(direction){let index=uiZoomSteps.findIndex(s=>Math.abs(s-uiZoom)<0.001);if(index===-1)index=Math.max(0,uiZoomSteps.indexOf(uiZoom));uiZoom=uiZoomSteps[Math.max(0,Math.min(uiZoomSteps.length-1,index+direction))];try{localStorage.setItem('rackmap-ui-zoom',String(uiZoom));}catch{}applyUiZoom();}
applyUiZoom();
let cloudMode=!localHost,maxStateBytes=24*1024*1024;
let sceneController=null;
function renderLogin(method=pinEnabled?'pin':'account'){
  mapController?.destroy();mapController=null;
  if(accountMode())return renderAccountLogin(accountMethod);
  ready=false;document.body.classList.add('login-view');document.body.classList.remove('rack-view');zoomControls.hidden=true;$('#dialog').close();
  const usePin=method==='pin'&&pinEnabled;
  $('#content').innerHTML=tr('<section class="panel setup login-card"><div class="login-mark">▤</div><div class="eyebrow">ԻՄ ՓԱՉ · ԱՇԽԱՏԱԿՑԻ ՄՈՒՏՔ</div><h1>Իմ փաչ</h1><p class="login-intro">Բացեք ընկերությունների բազան և խմբագրեք ռաքերն ու միացումները։</p>')+(pinEnabled&&accountEnabled?'<div class="login-tabs">'+button(tr('PIN կոդ'),'login-pin','',usePin?'primary active':'')+button(tr('Թիմային հաշիվ'),'login-account','',!usePin?'primary active':'')+'</div>':'')+'<form id="loginForm">'+(usePin?input('pin',tr('Աշխատակցի PIN'),'','password',`required inputmode="numeric" pattern="[0-9]{8,12}" minlength="8" maxlength="12" autocomplete="off" placeholder="${esc(tr('Մուտքագրեք PIN կոդը'))}"`):input('email',tr('Էլ․ փոստ'),'','email','required autocomplete="username"')+input('password',tr('Գաղտնաբառ'),'','password','required autocomplete="current-password"'))+tr('<p id="loginError" role="alert"></p><button class="button primary" type="submit">Բացել աշխատանքային տարածքը →</button></form><div class="actions" style="margin-top:12px;justify-content:center"><a class="button" href="/admin">'+esc(tr('Ադմին պանել'))+' →</a></div></section>');
  $('#leftPanel').inert=true;const rightToggle=$('#rightToggle');if(rightToggle)rightToggle.hidden=true;
  $('#loginForm').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;try{const fd=new FormData(e.target);await api(usePin?'/api/auth/pin':'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(usePin?{pin:fd.get('pin'),client:liveSessionId}:{email:fd.get('email'),password:fd.get('password')})});onboardingChoice=storageMode;rememberWorkspace();if(dirty||portDraftDirty){ready=true;render();}else await init();}catch(err){if($('#loginError'))$('#loginError').textContent=tr(err.message);}finally{b.disabled=false;}};
}
let panelPrefs={left:!window.matchMedia('(max-width:760px)').matches,right:!window.matchMedia('(max-width:760px)').matches};
let mapNavOpen=false;
let networkActiveTab='all';
try{const p=JSON.parse(localStorage.getItem('rackmap-panels'));if(p)for(const k of ['left','right'])if(typeof p[k]==='boolean')panelPrefs[k]=p[k];}catch{}
function applyPanels(){
  for(const k of ['left','right']){
    const open=k==='left'&&(document.body.classList.contains('map-view')||document.body.classList.contains('drawing-view'))&&!window.matchMedia('(max-width:760px)').matches?mapNavOpen:panelPrefs[k];
    document.body.classList.toggle(k+'-collapsed',!open);
    const panel=$('#'+k+'Panel');if(panel)panel.inert=!panelPrefs[k]&&!(k==='left'&&!window.matchMedia('(max-width:760px)').matches);
    document.querySelectorAll('[data-action="toggle-'+k+'"]').forEach(toggle=>toggle.setAttribute('aria-expanded',String(open)));
  }
  const rightToggle=$('#rightToggle');if(rightToggle)rightToggle.hidden=route().view!=='rack'||!$('#rightPanel');
  const mobile=window.matchMedia('(max-width:760px)').matches;
  const overlay=mobile&&(panelPrefs.left||(route().view==='rack'&&panelPrefs.right&&$('#rightPanel')));
  const panelBackdrop=$('#panelBackdrop');if(panelBackdrop)panelBackdrop.hidden=!overlay||!ready;
  document.body.classList.toggle('mobile-panel-open',!!overlay&&ready);
}
function togglePanel(k){if(k==='left'&&(document.body.classList.contains('map-view')||document.body.classList.contains('drawing-view'))&&!window.matchMedia('(max-width:760px)').matches){mapNavOpen=!mapNavOpen;applyPanels();return;}panelPrefs[k]=!panelPrefs[k];if(window.matchMedia('(max-width:760px)').matches&&panelPrefs[k])panelPrefs[k==='left'?'right':'left']=false;applyPanels();try{localStorage.setItem('rackmap-panels',JSON.stringify(panelPrefs));}catch{}}
let selectedPortId='',selectedPortIds=new Set(),portDraft=null,portDraftDirty=false,portTimer;
let activeCompanyId=new URLSearchParams(location.search).get('company')||'default',companies=[],companyBusy=false;
if(!new URLSearchParams(location.search).has('company'))try{activeCompanyId=localStorage.getItem('rackmap-active-company')||'default';}catch{}
if(demoMode)activeCompanyId='demo';
const recoveryKey=()=>demoMode?'rackmap-demo-recovery':accountMode()?'rackmap-account-'+accountUserId+'-'+activeCompanyId:personal()?'rackmap-personal-recovery-'+activeCompanyId:activeCompanyId==='default'?'rackmap-recovery-v2':'rackmap-recovery-v2-'+activeCompanyId;
function companyUrl(url,id=activeCompanyId){const u=new URL(url,location.href);u.searchParams.set('company',id);if(accountMode())u.searchParams.set('space','account');u.searchParams.set('lang',globalThis.RackI18n?.language||'hy');return u.pathname+u.search;}


const viewNames={get author(){return tr('Հեղինակ');},get help(){return tr('Օգնություն');},get overview(){return tr('Ընդհանուր տեսք');},get floors(){return tr('Հարկեր և ռաքեր');},get networks(){return tr('Ցանցեր ու Սարքեր');},get search(){return tr('Մալուխներ և որոնում');},get map(){return tr('Քարտեզ');},get drawing(){return tr('Գծագրություն');},get reports(){return tr('Հաշվետվություններ');},get settings(){return tr('Կարգավորումներ');},get rack(){return tr('Ռաքի տեսք');},get connections(){return tr('3D կապեր');}};
const button=(label,action,id='',cls='')=>`<button type="button" class="button ${cls}" data-action="${action}" data-id="${esc(id)}">${label}</button>`;
const input=(name,label,value='',type='text',extra='')=>type==='password'?`<div class="field password-field"><label for="${name}">${label}</label><div class="password-input-wrap"><input id="${name}" name="${name}" type="password" value="${esc(value)}" ${extra}><button type="button" class="password-toggle-btn" data-action="toggle-password" data-target="${name}" aria-label="${esc(tr('Ցուցադրել / թաքցնել'))}" title="${esc(tr('Ցուցադրել / թաքցնել'))}"><svg viewBox="0 0 24 24" class="eye-icon" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg></button></div></div>`:`<div class="field"><label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" value="${esc(value)}" ${extra}></div>`;
const secretInput=(name,label,value='')=>`<div class="field"><label for="${name}">${label}</label><div class="secret-wrap"><input id="${name}" name="${name}" type="password" value="${esc(value)}" maxlength="200" autocomplete="off" spellcheck="false"><button type="button" class="button small secret-toggle" data-action="toggle-secret" data-id="${esc(name)}">${tr('Ցույց տալ')}</button></div></div>`;
const ensureNetworks=s=>{if(!Array.isArray(s.networks))s.networks=[];return s.networks;};
const networkTypePreference=()=>{try{return localStorage.getItem('rackmap-network-type')||'';}catch{return '';}};
const rememberNetworkType=type=>{try{localStorage.setItem('rackmap-network-type',type);}catch{}};
const networkName=n=>D.hasService(state,n.name)?D.serviceLabel(state,n.name):n.name;
const networkLabel=n=>`${networkName(n)} · VLAN ${n.vlan}${n.ip?' · '+n.ip:''}`;
const deviceChoices=()=>[['',tr('Առանց ռաքի սարք')],...D.devices(state).map(x=>[x.d.id,`${x.f.name} / ${x.r.name} / ${x.d.name}`])];
const opts=(xs,value)=>xs.map(([v,l])=>`<option value="${esc(v)}" ${String(v)===String(value)?'selected':''}>${esc(l)}</option>`).join('');
const select=(name,label,xs,value='')=>{const selected=name==='name'&&!value&&networkTypePreference()&&xs.some(([key])=>key===networkTypePreference())?networkTypePreference():value;return `<div class="field"><label for="${name}">${label}</label><select name="${name}" id="${name}">${opts(xs,selected)}</select></div>`;};
const legend=()=>'<div class="legend">'+Object.keys(D.statuses).map(key=>`<span class="${key}">${esc(D.statusLabel(state,key))}</span>`).join('')+'</div>';
function serviceIconPicker(source,key){
 const selected=source.serviceIcons?.[key]|| (Object.hasOwn(D.serviceIconNames,key)?key:'other');
 return '<details class="service-icon-picker"><summary><svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+D.serviceIcon(selected)+'"/></svg>'+esc(tr(D.serviceIconNames[selected]))+'</summary><div class="service-icon-grid">'+Object.entries(D.serviceIconNames).map(([icon,label])=>`<label title="${esc(tr(label))}"><input type="radio" name="style-service-icon-${esc(key||'none')}" value="${icon}" ${icon===selected?'checked':''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${D.serviceIcon(icon)}"/></svg><span>${esc(tr(label))}</span></label>`).join('')+'</div></details>';
}
function serviceStyleRow(source,key,label){
  const suffix=key||'none',isCustom=key.startsWith('custom-'),value=isCustom?label:source.serviceLabels?.[key]||'';
  const used=key!==''&&D.serviceInUse({...D.empty(),...source},key);
  return `<div class="project-style-row service-style-row" data-service-style="${esc(key)}"><input type="hidden" name="style-service-key" value="${esc(key)}">${input(`style-service-label-${suffix}`,isCustom?tr('Ցանցի տեսակի անվանում'):label,value,'text',`maxlength="80" ${isCustom?'required':''} placeholder="${esc(label)}"`)}${input(`style-service-color-${suffix}`,tr('Գույն'),D.serviceColor(source,key),'color')}${serviceIconPicker(source,key)}<button type="button" class="button small danger" data-action="style-service-remove" ${used?'disabled':''} title="${esc(used?tr('Օգտագործվող տեսակը ջնջելուց առաջ փոխեք այն ցանցերում և պորտերում։'):tr('Ջնջել'))}">${tr('Ջնջել')}</button></div>`;
}
function styleFields(source={},open=false){
  const statuses=Object.entries(D.statuses).map(([key,label])=>`<div class="project-style-row">${input(`style-status-label-${key}`,label,source.statusLabels?.[key]||'','text',`maxlength="80" placeholder="${esc(label)}"`)}${input(`style-status-color-${key}`,tr('Գույն'),D.statusColor(source,key),'color')}</div>`).join('');
  const content=`<p class="hint">${tr('Ավելացրեք ցանցի տեսակ, խմբագրեք անվանումն ու գույնը կամ ջնջեք չօգտագործվող տեսակը։ Փոփոխությունները կիրառվում են «Պահպանել» սեղմելուց հետո։')}</p><fieldset><legend>${tr('Ցանցերի տեսակներ և պորտերի նշանակություններ')}</legend><div data-service-style-rows>${D.serviceEntries(source).map(([key,x])=>serviceStyleRow(source,key,x.label)).join('')}</div>${button(tr('＋ Ավելացնել ցանցի տեսակ'),'style-service-add','','small')}<p class="hint">${tr('Օգտագործվող տեսակը ջնջելուց առաջ փոխեք այն ցանցերում և պորտերում։')}</p></fieldset><fieldset><legend>${tr('Պորտերի վիճակներ')}</legend>${statuses}</fieldset>`;
  return open?`<div class="project-style">${content}</div>`:`<details class="project-style"><summary>${tr('Նախագծի անվանումներ և գույներ')}</summary>${content}</details>`;
}
function readStyle(fd){
  const keys=fd.getAll('style-service-key').map(String);
  const result={serviceIcons:{},serviceTypes:[],hiddenServices:Object.keys(D.services).filter(key=>key!==''&&!keys.includes(key)),serviceLabels:{},serviceColors:{},statusLabels:{},statusColors:{}};
  for(const [kind,entries]of [['service',keys],['status',Object.keys(D.statuses)]])for(const key of entries){
    const suffix=key||'none',label=String(fd.get(`style-${kind}-label-${suffix}`)||'').trim(),color=String(fd.get(`style-${kind}-color-${suffix}`)||'');
    if(kind==='service'&&key.startsWith('custom-'))result.serviceTypes.push({id:key,name:label,color});
    else{if(label)result[kind+'Labels'][key]=label;if(color)result[kind+'Colors'][key]=color;}
  }
  for(const key of keys){const icon=fd.get('style-service-icon-'+(key||'none'));if(icon)result.serviceIcons[key]=String(icon);}
  D.validate({...D.empty(),...result});return result;
}
const racks=()=>state.floors.flatMap(f=>f.racks.map(r=>({f,r})));
const findRack=id=>racks().find(x=>x.r.id===id);
const findDevice=id=>D.devices(state).find(x=>x.d.id===id);
const findPort=id=>D.ports(state).find(x=>x.p.id===id);
const panelPortFor=id=>{
  const item=findPort(id);
  if(!item)return null;
  if(item.d.type==='panel'||item.d.type==='router')return item;
  return D.ports(state).find(x=>x.p.switchPortId===id)||null;
};
const serviceVlan=service=>{
  if(!service)return '';
  const label=String(D.serviceLabel(state,service)||'').toLowerCase();
  const terms=[service.toLowerCase(),label].filter(Boolean);
  return D.networks(state).find(n=>terms.some(term=>String(n.name||'').toLowerCase().includes(term)))?.vlan||'';
};
const header=(title,sub,actions='')=>tr`<div class="page-head"><div><div class="eyebrow">ԻՄ ՓԱՉ / ԱՇԽԱՏԱՆՔԱՅԻՆ ՏԱՐԱԾՔ</div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div><div class="actions">${actions}</div></div>`;
function toast(message){message=tr(message);$('#toast').textContent=message;$('#toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').hidden=true,4500);}
function status(message,error=false){
  const el=$('#saveStatus');if(!el)return;
  el.title=message;
  el.dataset.error=String(error);
  const text=String(message||'');
  const isSaving=text.includes('Պահպանվում')||text.includes('Saving')||text.includes('Միանում')||text.includes('Connecting')||text.includes('Сохранение');
  const isDirty=text.includes('Չպահված')||text.includes('Unsaved')||text.includes('Несохранен');
  if(error){
    el.innerHTML=`<span class="save-status-wrap status-error" aria-label="${esc(message)}"><svg class="save-status-svg" viewBox="0 0 24 24" aria-hidden="true" fill="none"><circle cx="12" cy="12" r="9" stroke="#ef4444" stroke-width="2"/><line x1="12" y1="8" x2="12" y2="12.5" stroke="#ef4444" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="16" r="1" fill="#ef4444"/></svg></span>`;
  }else if(isSaving){
    el.innerHTML=`<span class="save-status-wrap status-saving" aria-label="${esc(message)}"><svg class="save-status-svg status-spin" viewBox="0 0 24 24" aria-hidden="true" fill="none"><circle cx="12" cy="12" r="9" stroke="#38bdf8" stroke-width="2" stroke-dasharray="28 14" stroke-linecap="round"/></svg></span>`;
  }else if(isDirty){
    el.innerHTML=`<span class="save-status-wrap status-pending" aria-label="${esc(message)}"><svg class="save-status-svg" viewBox="0 0 24 24" aria-hidden="true" fill="none"><circle cx="12" cy="12" r="9" stroke="#f59e0b" stroke-width="2" stroke-dasharray="3 3"/><circle cx="12" cy="12" r="3" fill="#f59e0b" class="status-pulse"/></svg></span>`;
  }else{
    el.innerHTML=`<span class="save-status-wrap status-saved" aria-label="${esc(message)}"><svg class="save-status-svg" viewBox="0 0 24 24" aria-hidden="true" fill="none"><circle cx="12" cy="12" r="9" stroke="#10b981" stroke-width="2"/><path class="status-check" d="M8 12.3l2.6 2.6L16 9.5" stroke="#10b981" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
  }
}
async function api(url,options){if(demoMode)return RackDemo.request(companyUrl(url),options);if(resetInProgress)throw new Error(tr('Հավելվածը մաքրվում է…'));if(!personal()||url.startsWith('/api/auth/'))await AppReset.ensureSessionCleared();if(personal()&&!url.startsWith('/api/auth/'))return PersonalStore.request(companyUrl(url),options);const res=await fetch(companyUrl(url),{...options,cache:'no-store'});const data=await res.json();if(!res.ok){if(res.status===401&&authRequired&&!['/api/auth/login','/api/auth/pin'].includes(url))renderLogin();const e=new Error(tr(data.error)||tr('Կապի սխալ'));e.code=res.status;throw e;}return data;}
function recovery(){if(resetInProgress||demoMode)return;try{localStorage.setItem(recoveryKey(),JSON.stringify({schema:2,state,revision,portDraft:portDraftDirty?portDraft:null,savedAt:new Date().toISOString()}));}catch{}}
function banner(message){message=tr(message);$('#connectionBanner').hidden=false;$('#connectionBanner').innerHTML=`${esc(message)} <div>${button(tr('Ներբեռնել իմ տվյալները'),'backup','','small')}${button(tr('Կրկին պահել'),'save','','small')}${button(tr('Բեռնել ընդհանուր տարբերակը'),'reload','','small')}</div>`;}
function scheduleSave(){if(resetInProgress)return;dirty=true;status(tr('Չպահված փոփոխություններ'));recovery();clearTimeout(saveTimer);if(autoSaveEnabled)saveTimer=setTimeout(()=>save(),500);}
async function save(){
  if(!activeCompanyId)return true;
  if(resetInProgress)return false;
  if(portDraftDirty&&!flushPortEditor())return false;
  if(!ready||conflict)return false;if(saving)return saving;
  clearTimeout(saveTimer);
  saving=(async()=>{
    while(dirty&&!resetInProgress){
      dirty=false;status(tr('Պահպանվում է…'));const submitted=structuredClone(state),body=JSON.stringify({state:submitted,revision});
      if(new Blob([body]).size>maxStateBytes){dirty=true;status(tr('Տվյալների չափը գերազանցում է պահպանման սահմանը'),true);recovery();banner(tr('Նվազեցրեք լուսանկարների չափը կամ ներբեռնեք JSON պատճենը։'));return false;}
      try{const result=await api('/api/state',{method:'PUT',headers:{'Content-Type':'application/json'},body});if(result.state){state=RackMerge.merge(submitted,state,result.state);D.validate(state);mergedNeedsRender=true;}revision=result.revision;}
      catch(e){dirty=true;conflict=e.code===409;status(tr('Չի պահպանվել'),true);recovery();banner(e.message);return false;}
    }
    status(personal()?tr('Պահված է սարքում'):tr('Պահված է'));$('#connectionBanner').hidden=true;
    if($('#portSaveStatus')&&!portDraftDirty)$('#portSaveStatus').textContent=tr('Պահված է։ Փոփոխությունները պահպանվում են ավտոմատ։');
    try{localStorage.removeItem(recoveryKey());}catch{}return true;
  })();
  try{return await saving;}finally{saving=null;}
}
function commit(fn,redraw=true){if(resetInProgress)throw new Error(tr('Հավելվածը մաքրվում է…'));if(conflict)throw new Error(tr('Նախ ներբեռնեք ձեր փոփոխությունները և բեռնեք ընդհանուր տարբերակը'));const next=structuredClone(state);fn(next);RackDrawingModel.pruneMapRoutes(next);D.validate(next);state=next;scheduleSave();if(redraw)render();}
function route(){const [v,id]=(location.hash.slice(1)||defaultWorkspaceView).split('/');return v==='reports'?{view:'settings',id:'reports'}:{view:viewNames[v]?v:defaultWorkspaceView,id};}
function updateDrawingEntry(){
  const entry=RackWorkspaceLinks.drawingEntry(location.href,{demo:demoMode,companyId:!personal()?activeCompanyId:''});
  document.querySelectorAll('[data-drawing-entry]').forEach(link=>{
    link.href=entry.href;
    if(entry.external){link.target='_blank';link.rel='noopener';link.title=tr('Բացել առանձին խմբագրիչը')+' · editor.ditaknet.com';}
    else {link.removeAttribute('target');link.removeAttribute('rel');link.title=tr('Գծագրություն');}
  });
  if(editorWorkspace){
    document.title=tr('Գծագրություն')+' · My Patch';
    document.querySelector('link[rel="canonical"]')?.setAttribute('href',RackWorkspaceLinks.editorOrigin+'/');
    document.querySelector('link[rel="manifest"]')?.setAttribute('href','/editor.webmanifest');
    document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content',tr('Գծագրություն'));
  }
}
let mapController=null;
function render(){
  updateDrawingEntry();
  mapController?.destroy();mapController=null;
  for(const key of Object.keys(D.statuses))document.documentElement.style.setProperty('--'+key,D.statusColor(state,key));
  document.body.classList.remove('login-view');
  sceneController?.destroy();sceneController=null;

  $('#companyLabel').textContent=state.company||tr('Նոր ընկերություն');renderCompanySelect();const {view,id}=route();document.body.classList.toggle('rack-view',view==='rack');zoomControls.hidden=view!=='rack';$('#breadcrumb').textContent=viewNames[view];
  document.querySelectorAll('nav a').forEach(a=>{const active=a.dataset.view===(view==='rack'?'floors':view);a.classList.toggle('active',active);if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
  if(view==='help'){renderHelp();applyPanels();return;}
  if(view==='author'){$('#content').innerHTML=RackHelp.author(tr,esc);applyPanels();return;}
  if(!activeCompanyId){$('#content').innerHTML=header(tr('Նախագծեր'))+`<section class="panel"><h2>${tr('Նախագծեր դեռ չկան')}</h2>${button(tr('Նոր ընկերություն'),'company-new','','primary')}</section>`;applyPanels();return;}
  if(!state.company&&view!=='settings'&&!accountReadOnly){renderSetup();applyPanels();return;}
  if(view==='overview')renderOverview();else if(view==='floors')renderFloors();else if(view==='map')mapController=RackMaps.mount($('#content'),{tr,esc,commit,api,requestedPlanId:id,canShare:!personal(),getRevision:()=>revision,getState:()=>state,modal,input,select,toast,download,save,confirm:confirmAction,redraw:render,readOnly:accountReadOnly,maxBytes:maxStateBytes,projectKey:storageMode+':'+accountUserId+':'+activeCompanyId});else if(view==='drawing')mapController=RackDrawings.mount($('#content'),{tr,esc,commit,layoutChanged:applyPanels,getState:()=>state,modal,input,select,toast,confirm:confirmAction,readOnly:accountReadOnly,maxBytes:maxStateBytes,projectKey:storageMode+':'+accountUserId+':'+activeCompanyId,mapPlanId:id?.startsWith('map-')?id.slice(4):'',drawingId:id?.startsWith('map-')?'':id});else if(view==='networks')renderNetworks();else if(view==='rack')renderRack(id);else if(view==='connections')renderConnections(id);else if(view==='search'||view==='reports')renderSearch(view);else renderSettings();
  applyPanels();updateLiveLabel();
}
function renderHelp(){$('#content').innerHTML=RackHelp.html(tr,esc);RackHelp.bind($('#content'));}
if(demoMode){const demoBadge=document.createElement('button');demoBadge.type='button';demoBadge.className='button demo-badge';demoBadge.dataset.action='demo-info';demoBadge.textContent=tr('Դեմո');demoBadge.title=tr('Դեմո ռեժիմ');$('.topbar').insertBefore(demoBadge,$('#languageToggle'));}
function renderSetup(){
  zoomControls.hidden=true;
  $('#content').innerHTML=tr`<section class="panel setup"><div class="eyebrow">ՆՈՐ ԱՇԽԱՏԱՆՔԱՅԻՆ ՏԱՐԱԾՔ</div><h1>Սկսենք ձեր շենքից</h1><p class="muted">Նշեք ընկերությունն ու հարկերի քանակը։ Հետո ընտրեք այն հարկերը, որտեղ կան ռաքեր։</p><form id="setupForm"><div class="form-grid">${input('company',tr('Ընկերության անվանում'),'','text',tr('required maxlength="200" placeholder="Ընկերություն"'))}${input('count',tr('Հարկերի քանակ'),3,'number','required min="1" max="200"')}</div>${backupFormatField()}${styleFields()}<div class="form-actions"><button class="button primary">Ստեղծել շենքը →</button></div><div id="setupError" class="form-error" hidden></div></form></section>`;
  $('#setupForm').onsubmit=e=>{e.preventDefault();const f=new FormData(e.target);try{commit(s=>{Object.assign(s,readStyle(f));s.backupFormat=f.get('backupFormat');s.company=f.get('company').trim();if(!s.company)throw new Error(tr('Գրեք ընկերության անվանումը'));s.floors=Array.from({length:+f.get('count')},(_,i)=>({id:uid(),name:tr`${i+1}-րդ հարկ`,racks:[]}));});toast(tr('Շենքը ստեղծված է'));}catch(err){$('#setupError').hidden=false;$('#setupError').textContent=tr(err.message);}};
}
function renderWelcome(){
  updateDrawingEntry();
  mapController?.destroy();mapController=null;
  ready=false;onboardingVisible=true;sceneController?.destroy();sceneController=null;
  document.body.classList.add('login-view');document.body.classList.remove('rack-view');zoomControls.hidden=true;$('#dialog').close();
  const icon=path=>`<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  const rack=icon('<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8M8 12h8M8 17h8"/>');
  const pin=icon('<rect x="5" y="2" width="14" height="20" rx="3"/><path d="M9 6h6M9 10h.01M15 10h.01M9 14h.01M15 14h.01M9 18h6"/>');
  const account=icon('<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>');
  const computer=icon('<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>');
  const backup=icon('<path d="M14 2H5v20h14V7Zm0 0v6h5M8 14h8m-4-3-3 3 3 3"/>');
  const arrow=icon('<path d="M5 12h14m-5-5 5 5-5 5"/>');
  $('#content').innerHTML=tr`<section class="welcome" aria-labelledby="welcomeTitle">
    <header class="welcome-heading"><span class="welcome-logo">${rack}</span><div><div class="eyebrow">ԻՄ ՓԱՉ</div><h1 id="welcomeTitle">Բարի գալուստ</h1><p>Բացեք ձեր նախագծերը կամ սկսեք նոր աշխատանք։</p></div></header>
    ${editorWorkspace?`<p class="hint">${tr('Սա գծագրության առանձին խմբագրիչն է։ Թիմային նախագծերը բացեք նույն PIN-ով կամ հաշվով։ Տեղային նախագծերը տեղափոխեք backup ֆայլով։')}</p>`:''}
    <div class="actions welcome-guide"><a class="button primary" href="/?demo=1" target="_blank" rel="noopener">${tr('Բացել դեմոն')}</a>${button(tr('Օգնություն'),'help-open')}<a class="button" href="/admin">${tr('Ադմին պանել')}</a></div><div class="welcome-options">
      <section class="welcome-choice welcome-team" aria-labelledby="welcomeTeamTitle">
        <div class="welcome-card-top"><span class="welcome-icon">${pin}</span><span class="welcome-tag">Թիմային աշխատանք</span></div>
        <h2 id="welcomeTeamTitle">Ունե՞ք PIN կոդ</h2><p>Բացեք ձեր թիմի նախագծերը ղեկավարից ստացած PIN կոդով։</p>
        <div class="welcome-team-note">${icon('<circle cx="8" cy="7" r="3"/><path d="M2 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6m2 4a5 5 0 0 1 4 4v3"/')}<span>Թիմի փոփոխությունները հասանելի են բոլոր միացած աշխատակիցներին։</span></div>
        <button type="button" class="button primary welcome-pin-button" data-action="team-login">Մուտք PIN-ով ${arrow}</button>
      </section>
      <section class="welcome-choice welcome-account" aria-labelledby="welcomeAccountTitle">
        <span class="welcome-icon">${account}</span><div class="welcome-choice-copy"><h2 id="welcomeAccountTitle">Իմ հաշիվը</h2><p>Ձեր անձնական նախագծերը՝ էլ․ փոստով կամ մուտքանունով և գաղտնաբառով։</p><div class="welcome-choice-actions">${button(tr('Մուտք գործել'),'account-login')}${button(tr('Ստեղծել հաշիվ'),'account-signup','','welcome-link')}</div></div>
      </section>
      <section class="welcome-choice welcome-local" aria-labelledby="welcomeLocalTitle">
        <span class="welcome-icon">${computer}</span><div class="welcome-choice-copy"><h2 id="welcomeLocalTitle">Աշխատել այս սարքում</h2><p>Առանց գրանցման։ Նախագծերը պահվում են միայն այս բրաուզերում։ Պահպանեք նաև պահուստային ֆայլ։</p><div class="welcome-choice-actions">${button(tr('Շարունակել այս սարքում'),'welcome-personal')}</div></div>
      </section>
    </div>
    <details class="welcome-restore"><summary>${backup}<span><strong>Վերականգնել նախագիծը</strong><small>Եթե արդեն ունեք պահուստային պատճեն</small></span>${icon('<path d="m6 9 6 6 6-6"/>')}</summary><div class="welcome-restore-body"><p>Բացեք նախկինում պահած JSON կամ Excel ֆայլը, կամ վերականգնեք կայքից։</p><div class="welcome-choice-actions">${button(tr('Ընտրել ֆայլը'),'welcome-file')}${button(tr('Վերականգնել կայքից'),'site-recover')}</div></div></details>
    <input id="welcomeImport" type="file" accept=".json,.xlsx,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden>
    <p class="welcome-footnote">Ընտրությունը կարող եք փոխել կարգավորումներում։</p>
  </section>`;
  $('#welcomeImport').onchange=async e=>{const file=e.target.files[0];if(!file)return;try{await restoreFile(file,{personalWorkspace:true});}catch(error){toast(error.message);}finally{e.target.value='';}};
}
function recoverFromSiteDialog(){
  modal(tr('Վերականգնել կայքից'),tr('<p class="hint">Ընտրեք՝ մուտք գործել PIN կոդով կամ մեր կայքում գրանցված մուտքանունով և գաղտնաբառով։</p>'),null,button(tr('PIN կոդով'),'site-recover-pin','','primary')+button(tr('Մուտքանուն և գաղտնաբառ'),'site-recover-login'));
}
function recoverAccountDialog(){
  modal(tr('Վերականգնել իմ ֆայլը'),tr`<p class="hint">Մուտքագրեք միայն PIN կոդը։ Անձնական PIN-ը կբացի ձեր հաշիվը, իսկ թիմային PIN-ը՝ ընդհանուր բազան։</p>${input('pin',tr('PIN կոդ'),'','password','required inputmode="numeric" pattern="[0-9]{8,12}" minlength="8" maxlength="12" autocomplete="one-time-code"')}`,async fd=>{
    await AppReset.ensureSessionCleared();
    const body={pin:fd.get('pin')};
    let response=await fetch('/api/account/recover',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    let result=await response.json();
    if(!response.ok){
      response=await fetch('/api/auth/pin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,client:typeof liveSessionId!=='undefined'?liveSessionId:''})});
      result=await response.json();
      if(!response.ok)throw new Error(result.error);
      storageMode='shared';onboardingChoice='shared';onboardingVisible=false;accountUserId='';accountReadOnly=false;
      rememberWorkspace();
      activeCompanyId='default';state=D.empty();dirty=false;conflict=false;portDraftDirty=false;portDraft=null;selectedPortId='';
      const teamUrl=new URL(location.href);teamUrl.hash='overview';teamUrl.searchParams.delete('company');history.replaceState(null,'',teamUrl);
      await init();return;
    }
    storageMode='account';onboardingChoice='account';onboardingVisible=false;accountUserId=result.user.id;accountReadOnly=false;
    rememberWorkspace();
    activeCompanyId='default';state=D.empty();dirty=false;conflict=false;portDraftDirty=false;portDraft=null;selectedPortId='';
    const url=new URL(location.href);url.hash='overview';url.searchParams.delete('company');history.replaceState(null,'',url);
    await init();
  });
  $('#modalForm button[type=submit]').textContent=tr('Բացել իմ պահուստային պատճենը');
}
function renderAccountLogin(method='login'){
  mapController?.destroy();mapController=null;
  accountMethod=method;onboardingVisible=false;ready=false;document.body.classList.add('login-view');document.body.classList.remove('rack-view');$('#dialog').close();
  const recovery=method==='recover',signup=method==='signup';
  const fields=signup?`<div class="signup-step" data-step="0">${input('firstName',tr('Անուն'),'','text','required maxlength="80" autocomplete="given-name"')}${input('lastName',tr('Ազգանուն'),'','text','required maxlength="80" autocomplete="family-name"')}<button class="button primary" type="button" data-signup-next>${tr('Հաջորդը')} →</button></div><div class="signup-step" data-step="1" hidden>${input('phone',tr('Հեռախոսահամար'),'','tel','required maxlength="40" autocomplete="tel"')}${input('username',tr('Username'),'','text','required pattern="[A-Za-z0-9._-]{3,40}" maxlength="40" autocomplete="username"')}<div class="actions">${button(tr('← Հետ'),'signup-prev')}<button class="button primary" type="button" data-signup-next>${tr('Հաջորդը')} →</button></div></div><div class="signup-step" data-step="2" hidden>${input('email',tr('Էլ․ փոստ'),'','email','required autocomplete="email" maxlength="320"')}${input('password',tr('Գաղտնաբառ'),'','password','required minlength="12" autocomplete="new-password" maxlength="1024"')}<p class="hint">${tr('Գաղտնաբառը՝ առնվազն 12 նիշ։ Էլ․ փոստը հաստատելուց հետո առաջին մուտքի ժամանակ կստանաք անձնական վերականգնման PIN։')}</p><div class="actions">${button(tr('← Հետ'),'signup-prev')}<button class="button primary" type="submit">${tr('Ստեղծել հաշիվ')}</button></div></div>`:`${input('email',tr('Էլ․ փոստ կամ մուտքանուն'),'','text','required autocomplete="username" maxlength="320"')}${recovery?input('pin',tr('Անձնական PIN'),'','password','required inputmode="numeric" pattern="[0-9]{8,12}" minlength="8" maxlength="12" autocomplete="one-time-code"'):input('password',tr('Գաղտնաբառ'),'','password','required autocomplete="current-password" maxlength="1024"')}<button class="button primary" type="submit">${recovery?tr('Բացել իմ պահուստային պատճենը'):tr('Մուտք գործել')}</button>`;
  $('#content').innerHTML=tr`<section class="panel setup login-card"><div class="login-mark">▤</div><div class="eyebrow">ԻՄ ՓԱՉ · ԱՆՁՆԱԿԱՆ ՀԱՇԻՎ</div><h1>${recovery?tr('Վերականգնել իմ ֆայլը'):signup?tr('Ստեղծել հաշիվ'):tr('Մուտք գործել')}</h1><p class="hint">${recovery?tr('Մուտքագրեք անձնական PIN-ը։'):signup?tr('Լրացրեք հաշվի տվյալները երեք պարզ քայլով։'):tr('Ձեր ընկերությունները և պահուստային պատճենները հասանելի կլինեն միայն ձեր հաշվին։')}</p>${signup?'<div class="signup-progress"><span data-progress="0">1</span><i></i><span data-progress="1">2</span><i></i><span data-progress="2">3</span></div>':''}<form id="loginForm">${fields}<p id="loginError" role="alert"></p></form><div class="login-tabs">${button(tr('Մուտք գործել'),'account-login','',method==='login'?'primary active':'')}${button(tr('Ստեղծել հաշիվ'),'account-signup','',method==='signup'?'primary active':'')}${button(tr('← Հետ'),'welcome-home')}</div></section>`;
  $('#loginForm').dataset.account='true';
  if(signup){
    let step=0;
    const showStep=next=>{step=next;document.querySelectorAll('.signup-step').forEach(x=>{const s=Number(x.dataset.step);x.hidden=s!==step;x.querySelectorAll('input').forEach(inp=>{inp.disabled=s>step;});});document.querySelectorAll('[data-progress]').forEach(x=>x.classList.toggle('active',Number(x.dataset.progress)<=step));};
    const nextStep=()=>{const current=document.querySelector(`.signup-step[data-step="${step}"]`);if(current&&[...current.querySelectorAll('input')].every(x=>x.reportValidity())){showStep(step+1);const nextInp=document.querySelector(`.signup-step[data-step="${step}"] input`);if(nextInp)nextInp.focus();}};
    document.querySelectorAll('[data-signup-next]').forEach(next=>next.onclick=nextStep);
    document.querySelectorAll('[data-action="signup-prev"]').forEach(back=>back.onclick=()=>showStep(Math.max(0,step-1)));$('#loginForm').onkeydown=e=>{if(e.key==='Enter'&&e.target.tagName==='INPUT'&&step<2){e.preventDefault();nextStep();}};showStep(0);
  }
  $('#loginForm').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button[type="submit"]');b.disabled=true;try{
    await AppReset.ensureSessionCleared();
    const fd=new FormData(e.target),res=await fetch('/api/account/'+method,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(fd))}),result=await res.json();
    if(!res.ok)throw new Error(result.error);
    if(result.confirmationRequired){renderAccountLogin('login');$('#loginForm input[name=email]').value=fd.get('email');$('#loginForm').insertAdjacentHTML('beforebegin','<p class="hint" role="status">'+esc(tr('Հաստատեք էլ․ փոստը, ապա մուտք գործեք։ Առաջին մուտքի ժամանակ կստեղծվեն ձեր անձնական բազան և PIN-ը։'))+'</p>');return;}
    storageMode='account';onboardingChoice='account';accountUserId=result.user.id;accountReadOnly=recovery;
    rememberWorkspace();
    activeCompanyId='default';state=D.empty();dirty=false;conflict=false;portDraftDirty=false;portDraft=null;selectedPortId='';
    const url=new URL(location.href);url.hash='overview';url.searchParams.delete('company');history.replaceState(null,'',url);
    await init();if(result.pin)showPersonalPin(result.pin);
  }catch(error){if($('#loginError'))$('#loginError').textContent=tr(error.message);}finally{b.disabled=false;}};
}
function showPersonalPin(pin){
  modal(tr('Պահպանեք ձեր անձնական PIN-ը'),tr`<p>Այս կոդը ցուցադրվում է միայն հիմա։ Պահպանեք այն ապահով տեղում՝ ձեր ֆայլերը վերականգնելու համար։</p><output class="personal-pin">${esc(pin)}</output><p class="hint">Թիմային PIN-երը ձեր անձնական հաշիվը չեն բացում։</p>`,null,button(tr('Պատճենել PIN-ը'),'copy-personal-pin','')+button(tr('Ներբեռնել PIN-ը'),'download-personal-pin','','primary'));
  $('#dialog [data-action=copy-personal-pin]').onclick=async()=>{try{await navigator.clipboard.writeText(pin);toast(tr('PIN-ը պատճենվեց'));}catch{toast(tr('Չհաջողվեց պատճենել'));}};
  $('#dialog [data-action=download-personal-pin]').onclick=()=>download(new Blob(['My Patch\n'+location.origin+'\nPIN: '+pin+'\n'],{type:'text/plain'}),'MyPatch-personal-PIN.txt');
}
async function beginWorkspace(mode){
  if(modeBusy||companyBusy)return;
  const fromWelcome=onboardingVisible;
  onboardingChoice=mode;onboardingVisible=false;
  try{localStorage.setItem('rackmap-workspace-choice',mode);localStorage.setItem('rackmap-storage-mode',mode);}catch{}
  await switchStorage(mode);
  if(fromWelcome&&ready){location.hash=defaultWorkspaceView;render();}
}
function floorCards(){return `<div class="floor-grid">${state.floors.map(f=>{
  const linked=(f.linkedRackIds||[]).map(rid=>findRack(rid)).filter(Boolean);
  const totalDevs=f.racks.reduce((n,r)=>n+r.devices.length,0)+linked.reduce((n,x)=>n+x.r.devices.length,0);
  const rackParts=[];
  if(f.racks.length)rackParts.push(`${f.racks.length} ${tr('ռաք')}`);
  if(linked.length)rackParts.push(`${linked.length} ${tr('կցված ռաք')}`);
  if(!rackParts.length)rackParts.push(`0 ${tr('ռաք')}`);
  const countDesc=`${rackParts.join(' · ')} · ${totalDevs} ${tr('սարք')}`;
  const rHtml=f.racks.map(r=>tr`<a class="rack-link" href="#rack/${r.id}"><span class="rack-icon">▤</span><span><strong>${esc(r.name)}</strong><small>${r.u}U · ${r.devices.length} սարք ${r.location?'· '+esc(r.location):''}</small></span><span class="arrow">→</span></a>`).join('');
  const lHtml=linked.map(({r,f:srcFloor})=>`<div class="rack-link"><a class="rack-link-main" href="#rack/${r.id}"><span class="rack-icon" title="${esc(tr('Կցված ռաք'))}">🔗</span><span><strong>${esc(r.name)} <span class="link-badge">${tr('Կցված')} · ${esc(srcFloor.name)}</span></strong><small>${r.u}U · ${r.devices.length} ${tr('սարք')} ${r.location?'· '+esc(r.location):''}</small></span></a><span class="rack-link-end"><a class="arrow" href="#rack/${r.id}" title="${esc(tr('Բացել ռաքը'))}">→</a><button type="button" class="rack-unlink-btn" data-action="rack-unlink" data-id="${f.id}:${r.id}" title="${esc(tr('Անջատել այս հարկից'))}" aria-label="${esc(tr('Անջատել այս հարկից'))}">✕</button></span></div>`).join('');
  const emptyHtml=(!f.racks.length&&!linked.length)?tr('<div class="empty" style="padding:18px">Այս հարկում ռաք դեռ չկա</div>'):'';
  return `<section class="floor-card"><div class="floor-title"><div><h3>${esc(f.name)}</h3><small>${esc(countDesc)}</small></div>${button(tr('Խմբագրել'),'floor',f.id,'small')}</div>${rHtml}${lHtml}${emptyHtml}<button class="floor-add" data-action="rack-new" data-id="${f.id}">＋ ${tr('Ավելացնել ռաք')}</button></section>`;
}).join('')}</div>`;}
function renderOverview(){const rs=racks(),ds=D.devices(state),all=D.rows(state),used=all.filter(x=>x.status==='used').length,fault=all.filter(x=>x.status==='fault').length;
  const nets=D.networks(state),hostCount=nets.reduce((n,x)=>n+x.hosts.length,0);
  const ipText=n=>{const ips=Array.isArray(n.ip)?n.ip:(n.ip?[n.ip]:[]);return ips.length?' · '+ips.map(esc).join(', '):'';};
  $('#content').innerHTML=header(state.company,tr('Շենքի ցանցային ենթակառուցվածքը՝ մեկ տեղում'),button(tr('＋ Ավելացնել հարկ'),'floor','','primary'))+tr`<div class="stats">${[[tr('Հարկեր'),state.floors.length,tr('Շենքի հարկերի քանակը')],[tr('Ռաքեր'),rs.length,tr`${ds.length} տեղադրված սարք`],[tr('Միացված պորտեր'),used,tr`${all.length} պորտից`],[tr('Ցանցեր'),nets.length,tr`${hostCount} սարքի IP`]].map(([l,n,h])=>`<div class="stat"><label>${l}</label><strong>${n}</strong><small>${h}</small></div>`).join('')}</div><div class="section-head"><h2>Հարկեր և ռաքեր</h2>${legend()}</div>${floorCards()||tr('<div class="empty">Ավելացրեք առաջին հարկը</div>')}${nets.length?`<section class="panel" style="margin-top:22px"><div class="section-head"><h2>${tr('Ցանցերի տվյալներ')}</h2><a class="button small" href="#networks">${tr('Բացել')}</a></div>${nets.map(n=>`<div class="device-item"><div><strong>${esc(n.name)}</strong><small>VLAN ${esc(n.vlan)}${ipText(n)} · ${n.hosts.length} ${tr('սարք')}</small></div></div>`).join('')}</section>`:''}${fault?tr`<section class="panel" style="margin-top:22px"><div class="section-head"><h2>Ստուգման ենթակա պորտեր</h2></div>${resultsTable(all.filter(x=>x.status==='fault').slice(0,6))}</section>`:''}`;
}
function renderFloors(){$('#content').innerHTML=header(tr('Հարկեր և ռաքեր'),tr`${state.floors.length} հարկ · ${racks().length} ռաք`,button(tr('＋ Ավելացնել հարկ'),'floor','','primary'))+floorCards();}
function renderNetworks(){
  const allNets=D.networks(state);
  const devices=D.devices(state);
  const allRacks=racks();
  const available=allRacks.length>0;

  const routers=devices.filter(x=>x.d.type==='router');
  const switches=devices.filter(x=>x.d.type==='switch');
  const panels=devices.filter(x=>x.d.type==='panel');
  const others=devices.filter(x=>!['router','switch','panel'].includes(x.d.type));

  const typeLabel=type=>D.hasService(state,type)?D.serviceLabel(state,type):type;
  const ipText=n=>{const ips=Array.isArray(n.ip)?n.ip:(n.ip?[n.ip]:[]);return ips.length?' · '+ips.map(esc).join(', '):'';};

  const pageHead=header(
    tr('Ցանցեր ու Սարքեր'),
    tr('Կառավարեք ռաուտերները, սվիչները, փաչ պանելները, ռաքերը և VLAN ցանցերը առանձին բաժիններով։'),
    `${button(tr('Մոդելների կատալոգ'),'model-catalog')}${button(tr('Կառավարել սարքերի տեսակները'),'device-types')}${button(tr('Ընտրովի PDF'),'selective-pdf','','outline')}${button(tr('＋ Ավելացնել ցանց'),'network-new','','primary')}`
  );

  const tabs=[
    {id:'all',label:tr('Բոլորը'),count:devices.length+allRacks.length},
    {id:'routers',label:`🌐 ${tr('Ռաուտերներ')}`,count:routers.length},
    {id:'switches',label:`⚡ ${tr('Սվիչներ')}`,count:switches.length},
    {id:'panels',label:`🔲 ${tr('Փաչ պանելներ')}`,count:panels.length},
    {id:'racks',label:`🗄️ ${tr('Ռաքեր')}`,count:allRacks.length},
    {id:'others',label:`🖥️ ${tr('Սերվերներ / UPS / Այլ')}`,count:others.length},
    {id:'vlans',label:`🔀 ${tr('VLAN Ցանցեր')}`,count:allNets.length}
  ];

  const tabsHtml=`
    <div class="category-tabs" role="tablist">
      ${tabs.map(t=>`
        <button type="button" class="category-tab ${networkActiveTab===t.id?'active':''}" data-action="network-tab" data-id="${t.id}" role="tab" aria-selected="${networkActiveTab===t.id}">
          <span>${t.label}</span>
          <span class="tab-badge">${t.count}</span>
        </button>
      `).join('')}
    </div>
  `;

  const showAll=networkActiveTab==='all';

  let routersHtml='';
  if(showAll||networkActiveTab==='routers'){
    routersHtml=`
      <section class="panel network-section">
        <div class="section-head">
          <div>
            <h2>🌐 ${tr('Ռաուտերներ')} <span class="tab-badge">${routers.length}</span></h2>
            <p class="hint">${tr('Ցանցային երթուղղիչներ (Routers), WAN մուտքեր և դարպասներ (Gateways)')}</p>
          </div>
          <div class="actions">
            <button type="button" class="button small primary" data-action="catalog-device-new" data-id="router" ${available?'':'disabled'}>${tr('＋ Ավելացնել ռաուտեր')}</button>
          </div>
        </div>
        ${!available?`<p class="hint">${tr('Սարք ավելացնելու համար նախ ստեղծեք ռաք։')} <a class="button small" href="#floors">${tr('Հարկեր և ռաքեր')}</a></p>`:''}
        ${routers.length?`
          <div class="table-wrap">
            <table class="network-device-table">
              <thead>
                <tr>
                  <th>${tr('Սարք')}</th>
                  <th>${tr('Սարքի մոդել')}</th>
                  <th>${tr('Ռաք / Տեղադրություն')}</th>
                  <th>${tr('Բարձրություն U')}</th>
                  <th>${tr('Պորտեր')}</th>
                  <th>${tr('Ցանց / IP')}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${routers.map(({d,r,f})=>{
                  const linkedHosts=D.hostsForDevice(state,d.id);
                  const firstHost=linkedHosts[0];
                  const hostLabel=firstHost?`${esc(firstHost.h.ip)} (VLAN ${esc(firstHost.n.vlan)})`:'—';
                  const sfpText=d.sfpCount?` + ${d.sfpCount} SFP`:'';
                  const copperCount=d.portList.length-(d.sfpCount||0);
                  return `
                    <tr>
                      <td><span class="device-color-dot" style="background:${esc(D.effectiveDeviceColor(d,r.devices))}"></span><strong>${esc(d.name)}</strong></td>
                      <td>${esc(d.model||'—')}</td>
                      <td>${esc(f.name)} / ${esc(r.name)} · U${d.pos}</td>
                      <td>${d.height}U</td>
                      <td>${copperCount} ${tr('պորտ')}${sfpText}</td>
                      <td>${hostLabel}</td>
                      <td>
                        <div class="actions">
                          ${button(tr('Խմբագրել'),'device',d.id,'small')}
                          ${button(tr('Կրկնօրինակել'),'catalog-device-copy',d.id,'small')}
                          <a class="button small" href="#rack/${encodeURIComponent(r.id)}">${tr('Ռաք')}</a>
                          <a class="button small" href="#connections/${encodeURIComponent(r.id)}">${tr('Միացումներ')}</a>
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `:`
          <div class="empty-section-notice">
            <p class="hint">${tr('Դեռ ռաուտեր չկա։ Սեղմեք «＋ Ավելացնել ռաուտեր» ընտրված ռաքում տեղադրելու համար։')}</p>
            <button type="button" class="button small" data-action="catalog-device-new" data-id="router" ${available?'':'disabled'}>${tr('＋ Ավելացնել ռաուտեր')}</button>
          </div>
        `}
      </section>
    `;
  }

  let switchesHtml='';
  if(showAll||networkActiveTab==='switches'){
    switchesHtml=`
      <section class="panel network-section">
        <div class="section-head">
          <div>
            <h2>⚡ ${tr('Սվիչներ')} <span class="tab-badge">${switches.length}</span></h2>
            <p class="hint">${tr('Կոմուտատորներ (Switches), PoE սնուցում և օպտիկական SFP կապեր')}</p>
          </div>
          <div class="actions">
            <button type="button" class="button small primary" data-action="catalog-device-new" data-id="switch" ${available?'':'disabled'}>${tr('＋ Ավելացնել սվիչ')}</button>
          </div>
        </div>
        ${!available?`<p class="hint">${tr('Սարք ավելացնելու համար նախ ստեղծեք ռաք։')} <a class="button small" href="#floors">${tr('Հարկեր և ռաքեր')}</a></p>`:''}
        ${switches.length?`
          <div class="table-wrap">
            <table class="network-device-table">
              <thead>
                <tr>
                  <th>${tr('Սարք')}</th>
                  <th>${tr('Սարքի մոդել')}</th>
                  <th>${tr('Տեսակ / PoE')}</th>
                  <th>${tr('Ռաք / Տեղադրություն')}</th>
                  <th>${tr('Բարձրություն U')}</th>
                  <th>${tr('Պորտեր (Զբաղված / Ազատ)')}</th>
                  <th>${tr('Օպտիկական SFP պորտեր')}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${switches.map(({d,r,f})=>{
                  const usedPorts=d.portList.filter(p=>p.status!=='free').length;
                  const freePorts=d.portList.length-usedPorts;
                  const poeLabel=d.modelType==='poe'?'PoE':d.modelType==='poe-plus'?'PoE+':tr('Առանց PoE');
                  return `
                    <tr>
                      <td><span class="device-color-dot" style="background:${esc(D.effectiveDeviceColor(d,r.devices))}"></span><strong>${esc(d.name)}</strong></td>
                      <td>${esc(d.model||'—')}</td>
                      <td>${esc(poeLabel)}</td>
                      <td>${esc(f.name)} / ${esc(r.name)} · U${d.pos}</td>
                      <td>${d.height}U</td>
                      <td><strong>${usedPorts}</strong> / ${freePorts} (${d.portList.length})</td>
                      <td>${d.sfpCount?`${d.sfpCount} SFP`:'—'}</td>
                      <td>
                        <div class="actions">
                          ${button(tr('Խմբագրել'),'device',d.id,'small')}
                          ${button(tr('Կրկնօրինակել'),'catalog-device-copy',d.id,'small')}
                          <a class="button small" href="#rack/${encodeURIComponent(r.id)}">${tr('Ռաք')}</a>
                          <a class="button small" href="#connections/${encodeURIComponent(r.id)}">${tr('Միացումներ')}</a>
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `:`
          <div class="empty-section-notice">
            <p class="hint">${tr('Դեռ սվիչ չկա։ Սեղմեք «＋ Ավելացնել սվիչ» ընտրված ռաքում տեղադրելու համար։')}</p>
            <button type="button" class="button small" data-action="catalog-device-new" data-id="switch" ${available?'':'disabled'}>${tr('＋ Ավելացնել սվիչ')}</button>
          </div>
        `}
      </section>
    `;
  }

  let panelsHtml='';
  if(showAll||networkActiveTab==='panels'){
    panelsHtml=`
      <section class="panel network-section">
        <div class="section-head">
          <div>
            <h2>🔲 ${tr('Փաչ պանելներ')} <span class="tab-badge">${panels.length}</span></h2>
            <p class="hint">${tr('Կոմուտացիոն պանելներ (Patch Panels), ODF և մալուխային միացումներ')}</p>
          </div>
          <div class="actions">
            <button type="button" class="button small primary" data-action="catalog-device-new" data-id="panel" ${available?'':'disabled'}>${tr('＋ Ավելացնել փաչ պանել')}</button>
          </div>
        </div>
        ${!available?`<p class="hint">${tr('Սարք ավելացնելու համար նախ ստեղծեք ռաք։')} <a class="button small" href="#floors">${tr('Հարկեր և ռաքեր')}</a></p>`:''}
        ${panels.length?`
          <div class="table-wrap">
            <table class="network-device-table">
              <thead>
                <tr>
                  <th>${tr('Սարք')}</th>
                  <th>${tr('Սարքի մոդել')}</th>
                  <th>${tr('Ռաք / Տեղադրություն')}</th>
                  <th>${tr('Բարձրություն U')}</th>
                  <th>${tr('Պորտեր (Զբաղված / Ազատ)')}</th>
                  <th>${tr('Կապված սվիչի հետ')}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${panels.map(({d,r,f})=>{
                  const usedPorts=d.portList.filter(p=>p.status!=='free').length;
                  const freePorts=d.portList.length-usedPorts;
                  const linkedCount=d.portList.filter(p=>p.switchPortId).length;
                  return `
                    <tr>
                      <td><span class="device-color-dot" style="background:${esc(D.effectiveDeviceColor(d,r.devices))}"></span><strong>${esc(d.name)}</strong></td>
                      <td>${esc(d.model||'—')}</td>
                      <td>${esc(f.name)} / ${esc(r.name)} · U${d.pos}</td>
                      <td>${d.height}U</td>
                      <td><strong>${usedPorts}</strong> / ${freePorts} (${d.portList.length})</td>
                      <td>${linkedCount?`${linkedCount} ${tr('պորտ')}`:'—'}</td>
                      <td>
                        <div class="actions">
                          ${button(tr('Խմբագրել'),'device',d.id,'small')}
                          ${button(tr('Կրկնօրինակել'),'catalog-device-copy',d.id,'small')}
                          <a class="button small" href="#rack/${encodeURIComponent(r.id)}">${tr('Ռաք')}</a>
                          <a class="button small" href="#connections/${encodeURIComponent(r.id)}">${tr('Միացումներ')}</a>
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `:`
          <div class="empty-section-notice">
            <p class="hint">${tr('Դեռ փաչ պանել չկա։ Սեղմեք «＋ Ավելացնել փաչ պանել» ընտրված ռաքում տեղադրելու համար։')}</p>
            <button type="button" class="button small" data-action="catalog-device-new" data-id="panel" ${available?'':'disabled'}>${tr('＋ Ավելացնել փաչ պանել')}</button>
          </div>
        `}
      </section>
    `;
  }

  let racksHtml='';
  if(showAll||networkActiveTab==='racks'){
    racksHtml=`
      <section class="panel network-section">
        <div class="section-head">
          <div>
            <h2>🗄️ ${tr('Ռաքեր')} <span class="tab-badge">${allRacks.length}</span></h2>
            <p class="hint">${tr('19" հեռահաղորդակցական պահարաններ, չափսեր և զբաղվածություն')}</p>
          </div>
          <div class="actions">
            ${button(tr('＋ Ավելացնել ռաք'),'rack-new-any','','small primary')}
            <a class="button small outline" href="#floors">${tr('Հարկեր և ռաքեր')}</a>
          </div>
        </div>
        ${allRacks.length?`
          <div class="table-wrap">
            <table class="network-device-table">
              <thead>
                <tr>
                  <th>${tr('Ռաքի անվանում')}</th>
                  <th>${tr('Հարկ')}</th>
                  <th>${tr('Բարձրություն U')}</th>
                  <th>${tr('Զբաղված U')}</th>
                  <th>${tr('Սարքեր')}</th>
                  <th>${tr('Տեղադրություն')}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${allRacks.map(({r,f})=>{
                  const usedU=r.devices.reduce((acc,dev)=>acc+(dev.height||1),0);
                  const pct=Math.round((usedU/r.u)*100);
                  return `
                    <tr>
                      <td><strong>${esc(r.name)}</strong></td>
                      <td>${esc(f.name)}</td>
                      <td>${r.u}U</td>
                      <td>${usedU}U / ${r.u}U (${pct}%)</td>
                      <td>${r.devices.length} ${tr('սարք')}</td>
                      <td>${esc(r.location||'—')}</td>
                      <td>
                        <div class="actions">
                          <a class="button small primary" href="#rack/${encodeURIComponent(r.id)}">${tr('Բացել ռաքը')}</a>
                          <a class="button small" href="#connections/${encodeURIComponent(r.id)}">${tr('Միացումներ')}</a>
                          ${button(tr('Խմբագրել'),'rack',r.id,'small')}
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `:`
          <div class="empty-section-notice">
            <p class="hint">${tr('Դեռ ռաքեր չկան։ Ստեղծեք առաջին ռաքը սարքեր տեղադրելու համար։')}</p>
            ${button(tr('＋ Ավելացնել ռաք'),'rack-new-any','','small primary')}
          </div>
        `}
      </section>
    `;
  }

  let othersHtml='';
  if(showAll||networkActiveTab==='others'){
    othersHtml=`
      <section class="panel network-section">
        <div class="section-head">
          <div>
            <h2>🖥️ ${tr('Սերվերներ, NVR, UPS և այլ սարքեր')} <span class="tab-badge">${others.length}</span></h2>
            <p class="hint">${tr('Սերվերներ, տեսաձայնագրիչներ, UPS սնուցում, օրգանայզերներ և դարակներ')}</p>
          </div>
          <div class="actions" style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="button small" data-action="catalog-device-new" data-id="server" ${available?'':'disabled'}>${tr('＋ Սերվեր')}</button>
            <button type="button" class="button small" data-action="catalog-device-new" data-id="nvr" ${available?'':'disabled'}>${tr('＋ NVR')}</button>
            <button type="button" class="button small" data-action="catalog-device-new" data-id="ups" ${available?'':'disabled'}>${tr('＋ UPS')}</button>
            <button type="button" class="button small" data-action="catalog-device-new" data-id="organizer" ${available?'':'disabled'}>${tr('＋ Օրգանայզեր')}</button>
            <button type="button" class="button small" data-action="catalog-device-new" data-id="shelf" ${available?'':'disabled'}>${tr('＋ Դարակ')}</button>
          </div>
        </div>
        ${!available?`<p class="hint">${tr('Սարք ավելացնելու համար նախ ստեղծեք ռաք։')} <a class="button small" href="#floors">${tr('Հարկեր և ռաքեր')}</a></p>`:''}
        ${others.length?`
          <div class="table-wrap">
            <table class="network-device-table">
              <thead>
                <tr>
                  <th>${tr('Սարք')}</th>
                  <th>${tr('Սարքի տեսակ')}</th>
                  <th>${tr('Սարքի մոդել')}</th>
                  <th>${tr('Ռաք / Տեղադրություն')}</th>
                  <th>${tr('Բարձրություն U')}</th>
                  <th>${tr('Պորտեր')}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${others.map(({d,r,f})=>`
                  <tr>
                    <td><span class="device-color-dot" style="background:${esc(D.effectiveDeviceColor(d,r.devices))}"></span><strong>${esc(d.name)}</strong></td>
                    <td>${esc(D.deviceTypes(state).find(([k])=>k===d.type)?.[1]||d.type)}</td>
                    <td>${esc(d.model||'—')}</td>
                    <td>${esc(f.name)} / ${esc(r.name)} · U${d.pos}</td>
                    <td>${d.height}U</td>
                    <td>${d.portList.length?`${d.portList.length} ${tr('պորտ')}`:'—'}</td>
                    <td>
                      <div class="actions">
                        ${button(tr('Խմբագրել'),'device',d.id,'small')}
                        ${button(tr('Կրկնօրինակել'),'catalog-device-copy',d.id,'small')}
                        <a class="button small" href="#rack/${encodeURIComponent(r.id)}">${tr('Ռաք')}</a>
                        <a class="button small" href="#connections/${encodeURIComponent(r.id)}">${tr('Միացումներ')}</a>
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `:`
          <div class="empty-section-notice">
            <p class="hint">${tr('Դեռ սերվերներ, NVR կամ UPS սարքեր ավելացված չեն։')}</p>
          </div>
        `}
      </section>
    `;
  }

  let vlansHtml='';
  if(showAll||networkActiveTab==='vlans'){
    vlansHtml=`
      <section class="panel network-section network-vlans">
        <div class="section-head">
          <div>
            <h2>🔀 ${tr('VLAN Ցանցեր և IP հասցեներ')} <span class="tab-badge">${allNets.length}</span></h2>
            <p class="hint">${tr('Նախօրոք գրանցեք VLAN-ները, VLAN IP-ները և սարքերի մուտքի տվյալները։')}</p>
          </div>
          <div class="actions">
            ${button(tr('＋ Ավելացնել ցանց'),'network-new','','small primary')}
          </div>
        </div>
        ${allNets.length?allNets.map(n=>`
          <div class="panel network-card" style="margin-top:14px">
            <div class="section-head">
              <div>
                <h2>${esc(typeLabel(n.name))}</h2>
                <p class="hint">VLAN ${esc(n.vlan)}${ipText(n)}</p>
              </div>
              <div class="actions">
                ${button(tr('Խմբագրել'),'network',n.id,'small')}
                ${button(tr('＋ Պահպանել IP / գաղտնաբառ'),'host-new',n.id,'small primary')}
              </div>
            </div>
            <div class="network-hosts">
              <strong>${tr('Սարքի IP և մուտք')}</strong>
              <span class="hint">${tr('Այս VLAN-ի սարքերի IP հասցեները, մուտքանունները և գաղտնաբառերը')}</span>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>${tr('Սարք')}</th>
                    <th>IP</th>
                    <th>${tr('Մուտքանուն')}</th>
                    <th>${tr('Գաղտնաբառ')}</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${n.hosts.map(h=>{
                    const linked=h.deviceId?findDevice(h.deviceId):null;
                    return `
                      <tr>
                        <td><strong>${esc(h.name)}</strong>${linked?`<small>${esc(linked.f.name)} · ${esc(linked.r.name)}</small>`:''}</td>
                        <td>${esc(h.ip)}</td>
                        <td>${esc(h.username||'—')}</td>
                        <td>${h.password?'••••••':'—'}</td>
                        <td>${button(tr('Փոխել'),'host',n.id+'/'+h.id,'small')}</td>
                      </tr>
                    `;
                  }).join('')||tr`<tr><td colspan="5">${tr('Դեռ սարքի IP և մուտքի տվյալներ չկան։ Սեղմեք «Պահպանել IP / գաղտնաբառ»։')}</td></tr>`}
                </tbody>
              </table>
            </div>
          </div>
        `).join(''):`
          <div class="empty-section-notice">
            <p class="hint">${tr('Ավելացրեք VLAN և այդ VLAN-ի IP-ն, ապա գրեք սարքերի IP-ները՝ մուտքանուններով և գաղտնաբառերով։')}</p>
            ${button(tr('＋ Ավելացնել ցանց'),'network-new','','small primary')}
          </div>
        `}
      </section>
    `;
  }

  $('#content').innerHTML=pageHead+tabsHtml+routersHtml+switchesHtml+panelsHtml+racksHtml+othersHtml+vlansHtml;
}
function networkModal(id=''){
  const network=D.networks(state).find(x=>x.id===id);
  const typeOptions=D.serviceEntries(state).filter(([key])=>key).map(([key])=>[key,D.serviceLabel(state,key)]);
  if(network?.name&&!typeOptions.some(([key])=>key===network.name))typeOptions.unshift([network.name,network.name]);
  const rememberedType=networkTypePreference();
  const selectedType=network?.name||(typeOptions.some(([key])=>key===rememberedType)?rememberedType:typeOptions[0]?.[0]||'');
  const ips=Array.isArray(network?.ip)?network.ip:(network?.ip?[network.ip]:['']);
  const ipFields=ips.map((ip,i)=>`<div class="network-ip-row"><div class="field"><label for="network-ip-${i}">${tr('Ցանցի IP կամ CIDR')} ${i+1}</label><input id="network-ip-${i}" name="ip" type="text" value="${esc(ip)}" maxlength="200" placeholder="192.168.10.0/24" inputmode="decimal"></div>${ips.length>1?button('−','network-ip-remove',String(i),'small danger'):''}</div>`).join('');
  modal(network?tr('Խմբագրել VLAN ցանցը'):tr('Նոր VLAN ցանց'),`<div class="form-grid">${select('name',tr('Ցանցի տեսակ'),typeOptions,network?.name||'')}${input('vlan',tr('VLAN ID'),network?.vlan||'','number','required min="1" max="4094" step="1" placeholder="10"')}</div><div id="networkIpFields">${ipFields}</div><p class="hint">${tr('VLAN ID-ն միայն ցանցի նույնացուցիչ է և ինքնուրույն չի փոխում պորտի նշանակությունը։')}</p>`,fd=>commit(s=>{
    const networks=ensureNetworks(s),name=String(fd.get('name')||'').trim(),vlan=String(fd.get('vlan')||'').trim(),ip=[...new Set(fd.getAll('ip').map(value=>String(value).trim()).filter(Boolean))];
    if(!name||!vlan)throw new Error(tr('Ընտրեք ցանցի տեսակը և գրեք VLAN ID-ն'));
    if(networks.some(x=>x.id!==id&&x.name.trim().toLowerCase()===name.toLowerCase()))throw new Error(tr('Այս անունով ցանց արդեն կա'));
    if(networks.some(x=>x.id!==id&&x.vlan===vlan))throw new Error(tr('Այս VLAN ID-ն արդեն օգտագործվում է'));
    const target=networks.find(x=>x.id===id);
    if(target)Object.assign(target,{name,vlan,ip});else networks.push({id:uid(),name,vlan,ip,hosts:[]});
  }),network?button(tr('Ջնջել ցանցը'),'network-delete',id,'danger'):'');
}
function deviceTypesModal(){
  const custom=Array.isArray(state.deviceTypes)?state.deviceTypes:[];
  modal(tr('Սարքերի տեսակներ և մոդելներ'),tr`<p class="hint">${tr('Ավելացրեք ձեր սարքերի տեսակները և մոդելները։ Դրանք կհայտնվեն «Նոր սարք» ձևի տեսակների և մոդելների ընտրացանկում։')}</p>${custom.length?`<div class="device-type-list">${custom.map(x=>`<div class="device-item" style="flex-wrap:wrap"><div><strong>${esc(x.name)}</strong><small>${x.models?.length?x.models.map(m=>esc(m.name)).join(' · '):tr('Մոդելներ չկան')}</small></div><div class="actions">${button(tr('＋ Մոդել'),'device-model-new',x.id,'small')}${button(tr('Ջնջել տեսակը'),'device-type-delete',x.id,'small danger')}</div></div>`).join('')}</div>`:tr('<p class="hint">Ձեր սեփական տեսակներ դեռ չկան։</p>')}${input('deviceTypeName',tr('Նոր սարքի տեսակի անվանում'),'','text',tr('maxlength="80" placeholder="Օրինակ՝ DVR կամ Access Point"'))}`,fd=>commit(s=>{
    const name=String(fd.get('deviceTypeName')||'').trim();if(!name)throw new Error(tr('Գրեք սարքի տեսակի անվանումը'));
    if(!Array.isArray(s.deviceTypes))s.deviceTypes=[];
    if(s.deviceTypes.some(x=>x.name.toLowerCase()===name.toLowerCase()))throw new Error(tr('Այս սարքի տեսակն արդեն կա'));
    const base=name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')||'device';
    let id=base,i=2;while(['panel','switch','router'].includes(id)||s.deviceTypes.some(x=>x.id===id))id=`${base}-${i++}`;
    s.deviceTypes.push({id,name,models:[]});
  }));
}
function deviceModelModal(typeId){
  const custom=state.deviceTypes?.find(x=>x.id===typeId);
  const typeName=custom?.name||(D.deviceTypes(state).find(([id])=>id===typeId)?.[1]||typeId);
  modal(tr('Ավելացնել մոդել')+' · '+typeName,`<div class="form-grid">
    ${input('modelName',tr('Մոդելի անվանում'),'','text',tr('maxlength="80" placeholder="Օրինակ՝ DS-7616NI-K2"'))}
    ${input('modelPorts',tr('Հիմնական պորտերի քանակ'),16,'number',`required min="${D.isNetworkDevice({type:typeId})?0:1}" max="96" step="1"`)}
    ${input('modelHeight',tr('Բարձրություն U'),1,'number','required min="1" max="60" step="1"')}
    ${D.isNetworkDevice({type:typeId})?input('modelSfp',tr('SFP պորտեր'),0,'number','min="0" max="16" step="1"'):''}
    ${typeId==='switch'?select('modelPoe',tr('Սվիչի մոդելի տեսակ'),[['none',tr('Առանց PoE')],['poe','PoE'],['poe-plus','PoE+']],'none'):''}
  </div>`,fd=>commit(s=>{
    const name=String(fd.get('modelName')||'').trim();
    if(!name)throw new Error(tr('Մոդելի անվանումը պարտադիր է'));
    const ports=Number(fd.get('modelPorts')),height=Number(fd.get('modelHeight')),sfp=Number(fd.get('modelSfp')||0);
    if(D.deviceModels(typeId,s).some(m=>m.name.trim().toLowerCase()===name.toLowerCase()))throw new Error(tr('Այս մոդելն արդեն կա'));
    D.saveDeviceModel(s,{type:typeId,name,ports,height,sfp,modelType:String(fd.get('modelPoe')||'none')});
    setTimeout(modelCatalogModal,0);
  }));
}
function modelCatalogModal(){
  const all=D.allCatalogModels(state);
  const body=`
    <div class="filters" style="margin-bottom:14px;display:flex;gap:8px;flex-wrap:wrap">
      <input id="catalogSearch" type="search" placeholder="${esc(tr('Որոնել մոդել…'))}" aria-label="${esc(tr('Որոնել մոդել'))}" style="flex:1;min-width:180px">
      <select id="catalogTypeFilter" aria-label="${esc(tr('Սարքի տեսակ'))}" style="min-width:140px">
        <option value="">${esc(tr('Բոլոր տեսակները'))}</option>
        ${D.deviceTypes(state).map(([id,name])=>`<option value="${esc(id)}">${esc(name)}</option>`).join('')}
      </select>
    </div>
    <div id="catalogList" class="catalog-list" style="max-height:52vh;overflow-y:auto;display:flex;flex-direction:column;gap:6px"></div>
  `;
  modal(tr('Սարքերի մոդելների կատալոգ'),body,null,button(tr('＋ Սվիչի մոդել'),'device-model-new','switch')+button(tr('＋ Ռաուտերի մոդել'),'device-model-new','router')+button(tr('＋ Ավելացնել նոր տեսակ կամ մոդել'),'device-types'));
  const dlg=$('#dialog');if(!dlg)return;
  const listEl=dlg.querySelector('#catalogList'), searchEl=dlg.querySelector('#catalogSearch'), typeEl=dlg.querySelector('#catalogTypeFilter');
  const available=racks().length>0;
  const draw=()=>{
    const q=searchEl.value.trim().toLowerCase(), filterType=typeEl.value;
    const filtered=all.filter(m=>(!filterType||m.typeId===filterType)&&(!q||m.name.toLowerCase().includes(q)||m.typeLabel.toLowerCase().includes(q)));
    if(!filtered.length){
      listEl.innerHTML=`<p class="hint">${tr('Մոդելներ չեն գտնվել')}</p>`;
      return;
    }
    listEl.innerHTML=filtered.map(m=>`
      <div class="device-item" style="justify-content:space-between;align-items:center;padding:10px 14px;border:1px solid var(--border,#dce7e4);border-radius:8px">
        <div>
          <strong style="display:block;font-size:14px">${esc(m.name)}</strong>
          <small class="muted">${esc(m.typeLabel)} · ${m.height}U${m.ports?` · ${m.ports} ${tr('պորտ')}`:''}${m.sfp?` · ${m.sfp} SFP`:''}${m.poe?` · PoE`:''}</small>
        </div>
        <div class="actions">
          <button type="button" class="button small primary" data-action="catalog-device-new" data-id="${esc(m.typeId)}" ${available?'':'disabled'} data-model="${esc(m.name)}">${tr('Ավելացնել ռաքում')}</button>
        </div>
      </div>
    `).join('');
  };
  searchEl.oninput=draw;
  typeEl.onchange=draw;
  draw();
}
async function importCloudProject(){
  if(personal()||accountReadOnly)return;
  if(!await save())return;
  const sources=(await api('/api/companies')).filter(x=>x.id!==activeCompanyId);
  if(!sources.length){toast(tr('Ներմուծման համար այլ նախագիծ չկա։'));return;}
  const destination=activeCompanyId;
  modal(tr('Ներմուծել cloud-ից'),`<p class="hint">${tr('Նպատակային նախագիծ')}: <strong>${esc(state.company)}</strong></p><form id="projectImportForm">
    <div class="form-grid">${select('source',tr('Սկզբնական նախագիծ'),[['',tr('Ընտրել')],...sources.map(x=>[x.id,x.name])],'')}${select('mode',tr('Ներմուծման եղանակ'),[['move',tr('Տեղափոխել')],['copy',tr('Պատճենել')]],'move')}</div>
    <p class="hint">${tr('Տեղափոխելիս ընտրված ռաքերը հեռացվում են սկզբնական նախագծից։ Պատճենելիս մնում են երկու նախագծերում։')}</p>
    <div id="projectImportRacks" class="project-import-racks"></div>
    <button class="button primary" type="submit" disabled>${tr('Նախադիտել ներմուծումը')}</button>
    <div id="projectImportPreview" aria-live="polite"></div></form>`);
  const form=$('#projectImportForm'),tree=$('#projectImportRacks'),preview=$('#projectImportPreview'),submit=form.querySelector('[type=submit]'),dlg=$('#dialog');
  let source=null,generation=0,sourceGeneration=0,pending=null,busy=false;
  const error=e=>{if(form.isConnected){$('#formError').textContent=tr(e.message);$('#formError').hidden=false;}};
  const invalidate=()=>{generation++;pending=null;preview.replaceChildren();$('#formError').hidden=true;};
  form.elements.source.onchange=async e=>{
    e.stopPropagation();source=null;invalidate();const ticket=++sourceGeneration;submit.disabled=true;tree.textContent=tr('Բեռնվում է…');
    const id=form.elements.source.value;if(!id){tree.replaceChildren();return;}
    try{
      const data=await api('/api/projects/import?source='+encodeURIComponent(id));
      if(!form.isConnected||ticket!==sourceGeneration)return;
      source=data;
      tree.innerHTML=data.floors.filter(f=>f.racks.length).map(f=>`<fieldset class="project-import-floor"><legend><label><input type="checkbox" data-floor="${esc(f.id)}"> ${esc(f.name)}</label></legend>${f.racks.map(r=>`<label class="project-import-rack"><input type="checkbox" name="rack" value="${esc(r.id)}" data-in-floor="${esc(f.id)}"><span>${esc(r.name)}</span><small>${r.devices} ${tr('սարք')}</small></label>`).join('')}</fieldset>`).join('')||`<p class="hint">${tr('Այս նախագծում ռաքեր չկան։')}</p>`;
    }catch(e){if(ticket===sourceGeneration&&form.isConnected){tree.replaceChildren();error(e);}}
  };
  form.onchange=e=>{
    invalidate();
    if(e.target.dataset.floor)for(const cb of tree.querySelectorAll('[name=rack]'))if(cb.dataset.inFloor===e.target.dataset.floor)cb.checked=e.target.checked;
    for(const group of tree.querySelectorAll('fieldset')){const all=[...group.querySelectorAll('[name=rack]')],checked=all.filter(x=>x.checked).length,head=group.querySelector('[data-floor]');head.checked=checked===all.length;head.indeterminate=checked>0&&checked<all.length;}
    submit.disabled=!source||!tree.querySelector('[name=rack]:checked');
  };
  form.onsubmit=async e=>{
    e.preventDefault();if(busy||!source)return;busy=true;submit.disabled=true;invalidate();
    const ticket=++generation;
    try{
      if(!await save())throw new Error(tr('Նախ պահպանեք գործող ընկերության փոփոխությունները։'));
      const request={sourceId:form.elements.source.value,sourceRevision:source.revision,targetRevision:revision,mode:form.elements.mode.value,rackIds:[...tree.querySelectorAll('[name=rack]:checked')].map(x=>x.value)};
      const result=await api('/api/projects/import',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...request,preview:true})});
      if(!form.isConnected||ticket!==generation)return;
      pending=request;const s=result.summary;
      preview.innerHTML=`<section class="project-import-summary"><h3>${tr('Ներմուծման ամփոփում')}</h3><p><strong>${esc(sources.find(x=>x.id===request.sourceId)?.name)}</strong> → <strong>${esc(state.company)}</strong> · ${esc(tr(request.mode==='move'?'Տեղափոխել':'Պատճենել'))}</p><ul>${[[s.floors,'Նոր հարկեր'],[s.racks,'Ռաքեր'],[s.devices,'Սարքեր'],[s.ports,'Պորտեր'],[s.plans,'Հատակագծեր'],[s.renamed,'Վերանվանվող տարրեր'],[s.detachedLinks,'Բաժանվող արտաքին կապեր']].map(([n,label])=>`<li>${tr(label)}: <strong>${n}</strong></li>`).join('')}</ul><p class="hint">${tr('Ներքին կապերը պահպանվում են։ Այլ նախագծում մնացող սարքերի կապերը անջատվում են։ Կրկնվող անուններին ավելացվում է համար։')}</p><label class="project-import-confirm"><input type="checkbox" id="projectImportConfirm"> ${tr('Հաստատում եմ ընտրված ռաքերի ներմուծումը')}</label><button type="button" id="projectImportApply" class="button primary" disabled>${tr('Կատարել ներմուծումը')}</button></section>`;
      $('#projectImportConfirm').onchange=e=>{e.stopPropagation();$('#projectImportApply').disabled=!e.target.checked;};
      $('#projectImportApply').onclick=async()=>{
        if(busy||!pending)return;
        if(dirty||revision!==pending.targetRevision||activeCompanyId!==destination){invalidate();error(new Error(tr('Նախագծերը փոխվել են։ Կրկին բացեք ներմուծումը։')));return;}
        busy=true;const preventClose=e=>e.preventDefault();dlg.addEventListener('cancel',preventClose);
        const controls=[...dlg.querySelectorAll('button,input,select')];controls.forEach(x=>x.disabled=true);
        try{
          const result=await api('/api/projects/import',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...pending,preview:false})});
          state=result.state;revision=result.revision;dirty=false;conflict=false;selectedPortId='';selectedPortIds.clear();
          try{localStorage.removeItem(recoveryKey());}catch{}
          dlg.close();render();status(tr('Պահված է'));toast(tr('Ներմուծումն ավարտված է'));
          refreshCompanies().catch(()=>{});
        }catch(e){error(e);}
        finally{busy=false;dlg.removeEventListener('cancel',preventClose);controls.forEach(x=>x.disabled=false);}
      };
    }catch(e){error(e);}finally{busy=false;if(form.isConnected)submit.disabled=!source||!tree.querySelector('[name=rack]:checked');}
  };
}
async function backupSnapshotsModal(){
  modal(tr('Ավտոմատ Backup snapshot-ներ'),`<div id="backupSnapshotsList"><p class="hint">${tr('Բեռնվում է…')}</p></div>`);
  try{
    const rows=await api('/api/backup/list');
    const host=$('#backupSnapshotsList');if(!host)return;
    if(!Array.isArray(rows)||!rows.length){
      host.innerHTML=`<p class="hint">${tr('Պահպանված snapshot-ներ դեռ չկան։')}</p>`;
      return;
    }
    const fmtSize=b=>b>1048576?`${(b/1048576).toFixed(1)} MB`:b>1024?`${(b/1024).toFixed(1)} KB`:`${b} B`;
    const fmtDate=d=>new Date(d).toLocaleString(globalThis.RackI18n?.locale||'hy-AM');
    host.innerHTML=`<div class="history-list" style="max-height:55vh;overflow-y:auto">${rows.map(x=>`
      <div class="history-row" style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--border,#dce7e4)">
        <span>
          <strong>${esc(fmtDate(x.created_at))}</strong><br>
          <small class="muted">${esc(x.space==='shared'?tr('Ընդհանուր բազա'):x.space==='account'?tr('Անձնական հաշիվ'):tr('Տեղական բազա'))} · ${fmtSize(x.size_bytes||0)}${x.revision!==null&&x.revision!==undefined?` · Rev ${x.revision}`:''}</small>
        </span>
        <div class="actions">
          ${button(tr('Նախադիտել և վերականգնել'),'backup-preview',x.id,'small primary')}
        </div>
      </div>
    `).join('')}</div>`;
  }catch(e){
    const host=$('#backupSnapshotsList');
    if(host)host.innerHTML=`<p class="hint">${esc(e.message||tr('Չհաջողվեց բեռնել backup-ների ցանկը'))}</p>`;
  }
}
async function backupPreviewModal(backupId){
  modal(tr('Backup snapshot-ի նախադիտում'),`<div id="backupPreviewBox"><p class="hint">${tr('Բեռնվում է…')}</p></div>`);
  try{
    const preview=await api(`/api/backup/preview?id=${encodeURIComponent(backupId)}`);
    const box=$('#backupPreviewBox');if(!box)return;
    const fmtDate=d=>new Date(d).toLocaleString(globalThis.RackI18n?.locale||'hy-AM');
    box.innerHTML=`
      <div class="backup-preview-card">
        <h3>${esc(preview.company||tr('Նախագիծ'))}</h3>
        <p class="hint">${tr('Ստեղծվել է')}՝ <strong>${esc(fmtDate(preview.created_at))}</strong> · Rev <strong>${preview.revision}</strong></p>
        <div class="release-summary" style="margin:12px 0">
          <div><span>${tr('Հարկեր')}</span><strong>${preview.floorsCount}</strong></div>
          <div><span>${tr('Ռաքեր')}</span><strong>${preview.racksCount}</strong></div>
          <div><span>${tr('Սարքեր')}</span><strong>${preview.devicesCount}</strong></div>
        </div>
        <div class="pin-users-notice" role="alert" style="margin-top:12px">
          <strong>${tr('Ուշադրություն')}</strong>
          <p>${tr('Վերականգնումը կփոխարինի ընթացիկ նախագծի տվյալները այս snapshot-ի տարբերակով։ Ընթացիկ վիճակը ավտոմատ կպահվի պատմության մեջ։')}</p>
        </div>
        <div class="form-actions" style="margin-top:16px">
          ${button(tr('Վերականգնել այս snapshot-ից'),'backup-restore-confirm',backupId,'danger')}
        </div>
      </div>
    `;
  }catch(e){
    const box=$('#backupPreviewBox');
    if(box)box.innerHTML=`<p class="hint">${esc(e.message||tr('Չհաջողվեց բեռնել snapshot-ը'))}</p>`;
  }
}
async function backupRestoreExecute(backupId){
  confirmAction(tr('Հաստատել վերականգնումը'),tr('Վերականգնե՞լ ընտրված snapshot-ը։ Ընթացիկ վիճակը կպահպանվի պատմության մեջ։'),async()=>{
    const res=await api('/api/backup/restore',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({backupId})});
    if(res.state){
      commit(s=>{Object.keys(s).forEach(k=>delete s[k]);Object.assign(s,res.state);});
      toast(tr('Snapshot-ը հաջողությամբ վերականգնված է'));
      $('#dialog').close();
    }
  });
}
function hostModal(value){
  const [networkId,hostId]=String(value||'').split('/'),network=D.networks(state).find(x=>x.id===networkId);
  if(!network)return;
  const host=network.hosts.find(x=>x.id===hostId),linked=host?.deviceId?findDevice(host.deviceId):null;
  const body=`<div class="form-grid">${input('name',tr('Սարքի անվանում'),host?.name||linked?.d.name||'','text','required maxlength="200"')}${input('ip',tr('IP հասցե'),host?.ip||'','text','required maxlength="200" placeholder="192.168.10.20" inputmode="decimal"')}${input('username',tr('Մուտքանուն'),host?.username||'','text','maxlength="200" autocomplete="off"')}${secretInput('password',tr('Գաղտնաբառ'),host?.password||'')}${select('deviceId',tr('Կապված սարք'),[['',tr('Չկապել')],...deviceChoices()],host?.deviceId||'')}</div><p class="hint">VLAN ${esc(network.vlan)} · ${esc(network.name)}</p>`;
  modal(host?tr('Խմբագրել սարքի IP-ն'):tr('Ավելացնել սարքի IP'),body,fd=>commit(s=>{
    const target=ensureNetworks(s).find(x=>x.id===networkId),name=String(fd.get('name')||'').trim(),ip=String(fd.get('ip')||'').trim(),deviceId=String(fd.get('deviceId')||'').trim();
    if(!target)throw new Error(tr('Ցանցը չի գտնվել'));
    if(target.hosts.some(x=>x.id!==hostId&&x.ip===ip))throw new Error(tr('Այս IP-ն արդեն օգտագործվում է այս ցանցում'));
    const next={id:host?.id||uid(),name,ip,username:String(fd.get('username')||'').trim(),password:String(fd.get('password')||''),deviceId};
    const current=target.hosts.find(x=>x.id===hostId);
    if(current)Object.assign(current,next);else target.hosts.push(next);
  }),host?button(tr('Ջնջել'),'host-delete',networkId+'/'+host.id,'danger'):'');
}
function pdfSpecialistOption(){
  return `<label class="check pdf-attribution-option"><input type="checkbox" name="showItSpecialist"><span>${esc(tr('Ցուցադրել ՏՏ մասնագետին'))}<small>ՏՏ Սիփան Դանիելյան</small></span></label>`;
}
async function openSelectivePdfModal(defaultKind='devices'){
  const current=state, language=globalThis.RackI18n?.language||'hy';
  const body=`<div class="form-grid">
    ${select('pdfLanguage',tr('PDF լեզու'),[['hy','Հայերեն'],['en','English'],['ru','Русский']],language)}
    ${select('pdfKind',tr('Բովանդակություն'),[['devices',tr('Սարքերի սխեմաներ')],['maps',tr('Քարտեզ')],['all',tr('Քարտեզ և սարքերի սխեմաներ')]],defaultKind)}
    ${select('pdfFloor',tr('Հարկ'),[['',tr('Բոլոր հարկերը')],...current.floors.map(f=>[f.id,f.name])],'')}
    ${select('pdfRack',tr('Ռաք'),[],'')}
    ${select('pdfType',tr('Սարքի տեսակ'),[['all',tr('Բոլոր սարքերը')],...D.deviceTypes(current)],'all')}
    ${select('pdfDevice',tr('Սարք'),[],'')}
    ${select('pdfPlan',tr('Տարածք / հատակագիծ'),[],'')}
  </div>${pdfSpecialistOption()}<p class="hint">${esc(tr('Արտահանումը ներառում է միայն ընտրված հարկը, տարածքը, ռաքը և սարքերը։'))}</p>`;
  modal(tr('Ընտրովի PDF'),body,async fd=>{
    const kind=String(fd.get('pdfKind')),floorId=String(fd.get('pdfFloor')),rackId=String(fd.get('pdfRack')),deviceType=String(fd.get('pdfType')),deviceId=String(fd.get('pdfDevice')),planId=String(fd.get('pdfPlan'));
    const sel=RackHandover.select(current,{floorId,rackId,deviceType,deviceId,planId});
    if((kind==='maps'&&!sel.plans.length)||(kind==='devices'&&!sel.devices.length)||(kind==='all'&&!sel.plans.length&&!sel.devices.length))throw new Error(tr('Ընտրված պայմաններով տվյալներ չկան'));
    if(!window.PDFDocument)await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='/pdfkit.js';s.onload=resolve;s.onerror=()=>reject(new Error(tr('Չհաջողվեց կատարել գործողությունը')));document.head.append(s);});
    const fontRes=await fetch('/assets/DejaVuSans.ttf');if(!fontRes.ok)throw new Error(tr('Չհաջողվեց կատարել գործողությունը'));
    const font=new Uint8Array(await fontRes.arrayBuffer());
    const outputTr=globalThis.RackI18n?.forLanguage?.(String(fd.get('pdfLanguage')))||tr;
    const chunks=await RackHandover.create(PDFDocument,current,{kind,floorId,rackId,deviceType,deviceId,planId,font,tr:outputTr,showItSpecialist:fd.has('showItSpecialist')});
    download(new Blob(chunks,{type:'application/pdf'}),`${current.company||'MyPatch'} - Handover.pdf`);
    toast(tr('Հաշվետվությունը պատրաստ է'));
  });
  const form=$('#modalForm');if(!form)return;
  const updateChoices=()=>{
    const floorId=form.elements.pdfFloor.value, type=form.elements.pdfType.value;
    const opt=(v,l)=>`<option value="${esc(v)}">${esc(l)}</option>`;
    const racks=current.floors.filter(f=>!floorId||f.id===floorId).flatMap(f=>f.racks.map(r=>({f,r})));
    form.elements.pdfRack.innerHTML=opt('',tr('Բոլոր ռաքերը'))+racks.map(x=>opt(x.r.id,x.f.name+' / '+x.r.name)).join('');
    const rackId=form.elements.pdfRack.value;
    const devs=D.devices(current).filter(x=>(!floorId||x.f.id===floorId)&&(!rackId||x.r.id===rackId)&&(type==='all'||x.d.type===type));
    form.elements.pdfDevice.innerHTML=opt('',tr('Բոլոր սարքերը'))+devs.map(x=>opt(x.d.id,x.f.name+' / '+x.r.name+' / '+x.d.name)).join('');
    const plans=(current.floorPlans||[]).filter(p=>!floorId||p.floorId===floorId);
    form.elements.pdfPlan.innerHTML=opt('',tr('Բոլոր հատակագծերը'))+plans.map(p=>opt(p.id,p.name)).join('');
  };
  updateChoices();
  form.elements.pdfFloor.onchange=()=>{form.elements.pdfRack.value='';form.elements.pdfDevice.value='';form.elements.pdfPlan.value='';updateChoices();};
  form.elements.pdfRack.onchange=()=>{form.elements.pdfDevice.value='';updateChoices();};
  form.elements.pdfType.onchange=()=>{form.elements.pdfDevice.value='';updateChoices();};
}
function devicePorts(d,byId,detail=false){
  const layout=D.portLayout(d),network=D.isNetworkDevice(d);
  return `<div class="device-ports-scroll"><div class="${detail?'port-overview':'mini-ports'} ${network?'network-ports':''}" style="--port-columns:${layout[0]?.columns||1}">${layout.map(({p,optical,row,column})=>{
    const x=byId.get(p.id),label=`${d.name} / ${p.number}${optical?' SFP':''} · ${D.statusLabel(state,x.status)}`;
    return `<button class="mini-port ${x.status}${optical?' optical-port':''}" ${network?`style="grid-row:${row+1};grid-column:${column+1}"`:''} data-action="port" data-id="${p.id}" aria-label="${esc(label)}" title="${esc(label)}">${optical?'<small>SFP</small>':''}<span>${p.number}</span></button>`;
  }).join('')}</div></div>`;
}
function renderRack(id){const found=findRack(id);if(!found){$('#content').innerHTML=header(tr('Ռաքը չի գտնվել'),tr('Ընտրեք ռաքը հարկերի ցանկից'))+tr('<a class="button" href="#floors">← Հարկեր և ռաքեր</a>');return;}const {f,r}=found;
  const rows=D.rows(state),byPort=new Map(rows.map(x=>[x.p.id,x]));const mobile=window.matchMedia('(max-width:760px)').matches;const narrow=window.matchMedia('(max-width:1150px)').matches;const unit=Math.max(mobile?248:88,...r.devices.map(d=>Math.ceil(((D.isNetworkDevice(d)?2:Math.ceil(d.portList.length/(mobile?6:narrow?12:24)))*(mobile?46:30)+60)/d.height)));let grid='';
  for(let u=r.u;u>=1;u--){const row=r.u-u+1,occupied=r.devices.some(d=>u>=d.pos&&u<d.pos+d.height);grid+=`<div class="rack-tick" style="grid-row:${row};grid-column:1">${u}</div><div class="rack-hole" style="grid-row:${row};grid-column:3">▪</div>`;if(!occupied)grid+=tr`<button class="rack-blank" data-action="device-new" data-id="${r.id}" data-pos="${u}" style="grid-row:${row};grid-column:2" title="Ավելացնել սարք U${u}">＋ Ազատ դիրք · ${u}U</button>`;}
  for(const d of r.devices){const devColor=D.effectiveDeviceColor(d,r.devices);grid+=tr`<section class="rack-device" style="grid-column:2;grid-row:${r.u-(d.pos+d.height-1)+1} / span ${d.height};--device:${devColor}"><div class="device-head"><button data-action="device-detail" data-id="${d.id}"><span class="rack-device-name">${esc(d.name)}</span><span class="rack-device-kind" style="color:${devColor};border-color:${devColor}55;background:${devColor}18">${esc(D.deviceTypes(state).find(([key])=>key===d.type)?.[1]||d.type)}</span></button><span class="device-move">${button('↑','device-move-up',d.id,'small')}${button('↓','device-move-down',d.id,'small')}<small>${d.portList.length} պորտ · ${d.height}U</small></span></div>${devicePorts(d,byPort)}</section>`;}
  $('#breadcrumb').textContent=`${f.name} / ${r.name}`;
  $('#content').innerHTML=header(r.name,`${f.name} · ${r.location||tr('Ռաքի առջևի տեսք')}`,tr`<a class="button" href="#floors">← Հարկեր</a><a class="button" href="#connections/${r.id}">3D կապեր</a>${button(tr('Խմբագրել ռաքը'),'rack',r.id)}${button(tr('＋ Սարք'),'device-new',r.id,'primary')}`)+tr`<div class="section-head">${legend()}<span class="hint">U1՝ ներքևում · ${r.u}U · Ctrl/⌘ + սեղմում՝ բազմակի ընտրություն</span></div><div class="rack-layout"><div class="rack-case"><div class="rack-rails" style="grid-template-rows:repeat(${r.u},${unit}px)">${grid}</div></div><aside class="rack-side" id="rightPanel"><div class="mobile-sheet-head"><strong>Պորտի գործիքներ</strong><button class="button small" data-action="toggle-right" aria-label="Փակել գործիքները">Փակել ×</button></div><section id="portTools" class="panel port-tools" aria-label="Պորտի գործիքներ"></section><details class="panel rack-info"><summary>Ռաքի տվյալներ և լուսանկար</summary><h2>Ռաքի տվյալներ</h2><div class="rack-detail"><div><small>Չափ</small>${r.u}U</div><div><small>Զբաղեցված է</small>${r.devices.reduce((n,d)=>n+d.height,0)}U</div><div><small>Սարքեր</small>${r.devices.length}</div><div><small>Պորտեր</small>${r.devices.reduce((n,d)=>n+d.portList.length,0)}</div></div>${r.photo?tr`<button class="text-button" data-action="photo" data-id="${r.id}" aria-label="Բացել ռաքի լուսանկարը"><img class="photo" src="${esc(r.photo)}" alt="${esc(r.name)} լուսանկար"></button>`:tr('<div class="empty" style="padding:18px 0">Լուսանկար չկա</div>')}${button(r.photo?tr('Փոխել լուսանկարը'):tr('＋ Ավելացնել լուսանկար'),'photo-upload',r.id,'small')}${r.photo?button(tr('Հեռացնել'),'photo-remove',r.id,'small'):''}<input type="file" id="photoInput" accept="image/png,image/jpeg,image/webp" hidden></details><section class="panel"><h2>Սարքերի ցանկ</h2>${[...r.devices].sort((a,b)=>b.pos-a.pos).map(d=>{const devColor=D.effectiveDeviceColor(d,r.devices);return `<div class="device-item"><div style="display:flex;align-items:center;gap:8px"><span class="device-color-dot" style="background:${esc(devColor)};display:inline-block;width:10px;height:10px;border-radius:50%;flex-shrink:0;box-shadow:0 0 4px ${esc(devColor)}88"></span><div><strong>${esc(d.name)}</strong><small>U${d.pos} · ${d.height}U · ${esc(D.deviceTypes(state).find(([key])=>key===d.type)?.[1]||d.type)}</small></div></div><span class="device-move">${button('↑','device-move-up',d.id,'small')}${button('↓','device-move-down',d.id,'small')}${button(tr('Բացել'),'device-detail',d.id,'small')}</span></div>`;}).join('')||tr('<p class="hint">Սեղմեք ռաքի ազատ U դիրքի վրա՝ սարք ավելացնելու համար։</p>')}</section></aside></div>`;
  renderPortTools();paintPorts();
}
function renderConnections(id){
  const found=findRack(id);if(!found){$('#content').innerHTML=header(tr('Ռաքը չի գտնվել'),tr('Ընտրեք ռաքը հարկերի ցանկից'));return;}
  const scene=Rack3D.buildScene(state,id);
  const audit=RackConnections.inspect(state,id),summary=audit.summary;
  const issueNames={unlinked:tr('Չկապված'),duplicate:tr('Կրկնված'),wrong:tr('Սխալ կապ')};
  const endpoint=x=>x?`${x.f.name} / ${x.r.name} / ${x.d.name} · ${x.p.number}`:tr('Պորտը չի գտնվել');
  const issueList=audit.issues.map(item=>`<div class="scene-issue"><div><strong>${esc(endpoint(item.from))}</strong><small>${esc(item.to?endpoint(item.to):item.from.p.switchPortId?tr('Պորտը չի գտնվել'):'—')}</small><span>${item.issues.map(code=>`<b class="scene-issue-${code}">${esc(issueNames[code])}</b>`).join('')}</span></div>${button(tr('Բացել պորտը'),'port',item.id,'small')}</div>`).join('');
  const sceneControl=(glyph,action,label)=>`<button type="button" class="button scene-control" data-action="${action}" aria-label="${tr(label)}" title="${tr(label)}">${glyph}</button>`;
  $('#content').innerHTML=header(found.r.name+tr(' · 3D կապեր'),tr('Քաշեք պատկերը՝ պտտելու համար, մկնիկի անիվով՝ մոտեցրեք։ Միացում ընտրելիս ընդգծվում են երկու ծայրերը։'),tr`<a class="button" href="#rack/${id}">← Խմբագրել ռաքը</a>`)+tr`
    <div class="scene-layout"><section class="scene-stage"><div class="scene-toolbar" role="group" aria-label="${tr('3D դիտման կառավարում')}"><div class="scene-control-group">${sceneControl('↶','scene-left','Պտտել ձախ')}${sceneControl('↷','scene-right','Պտտել աջ')}${sceneControl('↑','scene-up','Թեքել վեր')}${sceneControl('↓','scene-down','Թեքել վար')}</div><div class="scene-control-group">${sceneControl('＋','scene-in','Մոտեցնել')}${sceneControl('−','scene-out','Հեռացնել')}</div><div class="scene-control-group">${sceneControl('▣','scene-front','Առջևից դիտել')}${sceneControl('⟲','scene-reset','Սկզբնական տեսք')}</div><span class="scene-toolbar-tip">${tr('Քաշեք մոդելը՝ պտտելու համար')}</span></div><canvas id="rackCanvas" tabindex="0" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown + - Home Escape" aria-describedby="sceneHelp" aria-label="Ռաքի պտտվող 3D մոդել և գրանցված մալուխների կապեր">Միացումների ցանկը հասանելի է կողքի հատվածում։</canvas></section>
    <aside class="panel scene-links"><div class="scene-links-heading"><div><div class="eyebrow">3D / LINK MAP</div><h2>Միացումներ</h2></div><strong class="scene-count">${scene.links.length}</strong></div><div class="scene-report-actions">${button('PDF','connections-pdf',id,'small')}${button('Excel','connections-xlsx',id,'small')}</div><div class="scene-audit-summary"><span>${tr('Կապված')} <strong>${summary.linked}</strong></span><span>${tr('Չկապված')} <strong>${summary.unlinked}</strong></span><span>${tr('Կրկնված')} <strong>${summary.duplicate}</strong></span><span>${tr('Սխալ կապ')} <strong>${summary.wrong}</strong></span></div><details class="scene-issues" ${audit.issues.length?'open':''}><summary>${tr('Ստուգման արդյունք')} · ${audit.issues.length}</summary>${issueList||`<p class="hint">${tr('Խնդիրներ չեն գտնվել')}</p>`}</details>${serviceLegend()}<p id="sceneHelp" class="hint">Ձախ կոճակով քաշեք՝ պտտելու համար։ Shift-ով կամ աջ կոճակով քաշեք՝ մոդելը տեղափոխելու համար։ Մասշտաբը փոխելիս կենտրոնում մնում է կուրսորի տակ գտնվող հատվածը։</p><p class="hint scene-keyboard-hint">${tr('Ստեղնաշարով՝ սլաքներ, +/−, Home կամ Esc։')}</p><div class="scene-link-list">${scene.links.map(l=>`<div class="scene-link" data-link="${l.id}" style="--service-color:${l.color}"><button type="button" data-action="scene-select" data-id="${l.id}"><i style="background:${l.color}"></i><strong>${esc(l.cable||tr('Մալուխ'))}</strong><span>${esc(l.label)}</span><small>${esc(D.serviceLabel(state,l.service))} · VLAN ${esc(l.vlan||'—')}${l.external?tr(' · Այլ ռաք'):''}</small></button>${button(tr('Խմբագրել պորտը'),'port',l.id,'small')}</div>`).join('')||tr('<p class="empty">Նախ պորտի աջ վահանակում ընտրեք միացված սվիչի պորտը։</p>')}</div></aside></div>`;
  const highlight=id=>document.querySelectorAll('.scene-link').forEach(el=>el.classList.toggle('selected',el.dataset.link===id));
  const animationControl=document.createElement('button');animationControl.type='button';animationControl.className='button';animationControl.dataset.action='scene-animation';animationControl.textContent=tr('Անիմացիա');animationControl.title=tr('Կապերի ցուցադրական անիմացիա․ իրական տրաֆիկ չի չափվում');animationControl.setAttribute('aria-pressed','false');
  $('.scene-toolbar').append(animationControl);
  sceneController=Rack3D.mount($('#rackCanvas'),scene,highlight,{onAnimationChange:enabled=>animationControl.setAttribute('aria-pressed',String(enabled))});
}
let searchPageSize=50;
function searchChoices(){
  return {
    floor:[['',tr('Բոլոր հարկերը')],...state.floors.map(f=>[f.id,f.name])],
    rack:[['',tr('Բոլոր ռաքերը')],...racks().filter(x=>!filters.floor||x.f.id===filters.floor).map(x=>[x.r.id,`${x.f.name} / ${x.r.name}`])],
    type:[['',tr('Բոլոր սարքերը')],...D.deviceTypes(state)],
    service:[['',tr('Բոլոր նշանակությունները')],['__none__',tr('Չնշված')],...D.serviceEntries(state).filter(([key])=>key).map(([key])=>[key,D.serviceLabel(state,key)])],
    vlan:[['',tr('Բոլոր VLAN-ները')],['__none__',tr('Չնշված')],...[...new Set(D.rows(state).map(x=>x.vlan).filter(Boolean))].sort((a,b)=>String(a).localeCompare(String(b),undefined,{numeric:true})).map(value=>[value,'VLAN '+value])],
    link:[['',tr('Բոլոր կապերը')],['linked',tr('Կապված')],['unlinked',tr('Չկապված')]]
  };
}
function filterControls(){
  const names={floor:tr('Հարկ'),rack:tr('Ռաք'),type:tr('Սարքի տեսակ'),service:tr('Նշանակություն'),vlan:'VLAN',link:tr('Կապ')};
  return `<section class="panel cable-filters" aria-label="${tr('Որոնման ֆիլտրեր')}"><div class="cable-query"><svg class="cable-query-icon" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg><label class="sr-only" for="cableQuery">${tr('Որոնում')}</label><input id="cableQuery" type="search" data-filter="query" value="${esc(filters.query)}" placeholder="${tr('Անուն, մալուխ, սենյակ, սարք կամ IP հասցե…')}" aria-describedby="cableSearchHelp" autocomplete="off">${button(tr('Մաքրել ֆիլտրերը'),'search-clear','','small')}</div><p id="cableSearchHelp" class="hint">${tr('Գրեք մեկ կամ մի քանի բառ։ Արդյունքները թարմացվում են անմիջապես։')}</p><div class="cable-filter-grid">${Object.entries(searchChoices()).map(([key,items])=>`<label class="field" for="search-${key}"><span>${names[key]}</span><select id="search-${key}" data-filter="${key}">${opts(items,filters[key]||'')}</select></label>`).join('')}</div></section>`;
}
function resultsTable(rows){
  const cell=(name,html)=>`<td data-label="${esc(tr(name))}">${html}</td>`;
  return `<div class="table-wrap cable-table"><table><caption class="sr-only">${tr('Մալուխներ և որոնում')}</caption><thead><tr>${['Սարք / մալուխ','Պորտի տեղադրություն','Միացված պորտ','Նպատակակետ','Նշանակություն','Վիճակ','Գործողություն'].map(name=>`<th scope="col">${tr(name)}</th>`).join('')}</tr></thead><tbody>${rows.map(x=>`<tr>
    ${cell('Սարք / մալուխ',`<div class="cable-identity"><span class="cable-symbol"><svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${D.serviceIcon(x.service,state)}"/></svg></span><div><strong>${esc(x.endpointName||x.cable||tr('Անվանում չկա'))}</strong><small>${esc(x.cable||tr('Մալուխը նշված չէ'))}</small></div></div>`)}
    ${cell('Պորտի տեղադրություն',`<strong>${esc(x.device)} <span class="cable-port">${x.port}</span></strong><small>${esc(x.floor)} · ${esc(x.rack)}</small>${x.model?`<small>${esc(x.model)}</small>`:''}`)}
    ${cell('Միացված պորտ',x.connection?`<span class="cable-connected">${esc(x.connection)}</span>`:`<span class="muted">${tr('Չկապված')}</span>`)}
    ${cell('Նպատակակետ',`<strong>${esc(x.room||x.destination||'—')}</strong><small>${esc([x.room?x.destination:'',x.door,x.side].filter(Boolean).join(' · '))}</small>${x.notes?`<small class="cable-note" title="${esc(x.notes)}">${esc(x.notes)}</small>`:''}`)}
    ${cell('Նշանակություն',`${esc(x.service?D.serviceLabel(state,x.service):tr('Չնշված'))}<small>${x.vlan?'VLAN '+esc(x.vlan):'—'}</small>`)}
    ${cell('Վիճակ',`<span class="status ${x.status}">${esc(D.statusLabel(state,x.status))}</span>`)}
    ${cell('Գործողություն',`<div class="cable-row-actions">${button(tr('Բացել պորտը'),'port',x.p.id,'small')}<a class="cable-rack-link" href="#rack/${esc(x.r.id)}">${tr('Բացել ռաքը')} ↗</a></div>`)}
  </tr>`).join('')}</tbody></table></div>`;
}
function renderSearch(view){
  const report=view==='reports';
  $('#content').innerHTML=header(report?tr('Հաշվետվություններ'):tr('Մալուխներ և որոնում'),report?tr('Արտահանումը ներառում է ընտրված ֆիլտրերին համապատասխան բոլոր պորտերը։'):tr('Գտեք սարքը, ստուգեք կապը և բացեք պորտի քարտը։'),button('↓ Excel','xlsx')+button('↓ PDF','pdf','','primary'))+filterControls()+'<div id="searchStats" class="cable-stats"></div><div id="results"></div>';
  renderResults();
}
function updateSearchFilter(key,value){
  if(key==='all')filters={query:'',floor:'',rack:'',type:'',service:'',vlan:'',link:'',status:'',sort:filters.sort||'location'};
  else filters[key]=value;
  if(key==='floor')filters.rack='';
  const rackSelect=$('[data-filter=rack]');if(rackSelect&&(key==='floor'||key==='all'))rackSelect.innerHTML=opts(searchChoices().rack,filters.rack||'');
  document.querySelectorAll('[data-filter]').forEach(control=>{if(control.tagName==='INPUT'||control.tagName==='SELECT')control.value=filters[control.dataset.filter]||'';});
  page=0;renderResults();
}
function renderResults(){
  const host=$('#results');if(!host)return;
  const candidates=D.rows(state,{...filters,status:'',sort:filters.sort||'location'}),all=filters.status?candidates.filter(x=>x.status===filters.status):candidates;
  const counts={free:0,used:0,fault:0};for(const row of candidates)counts[row.status]++;
  const stats=$('#searchStats');if(stats)stats.innerHTML=[['',tr('Բոլոր պորտերը'),candidates.length],...Object.keys(D.statuses).map(key=>[key,D.statusLabel(state,key),counts[key]])].map(([key,label,count])=>`<button type="button" class="cable-stat ${key||'all'}" data-action="search-status" data-id="${key}" aria-pressed="${(filters.status||'')===key}"><span>${esc(label)}</span><strong>${count}</strong></button>`).join('');
  const pages=Math.max(1,Math.ceil(all.length/searchPageSize));page=Math.max(0,Math.min(page,pages-1));const slice=all.slice(page*searchPageSize,(page+1)*searchPageSize);
  const choices=searchChoices(),filterNames={query:tr('Որոնում'),floor:tr('Հարկ'),rack:tr('Ռաք'),type:tr('Սարքի տեսակ'),service:tr('Նշանակություն'),vlan:'VLAN',link:tr('Կապ'),status:tr('Վիճակ')};
  const chips=Object.entries(filterNames).filter(([key])=>filters[key]).map(([key,label])=>{const value=key==='status'?D.statusLabel(state,filters[key]):choices[key]?.find(([id])=>String(id)===String(filters[key]))?.[1]||filters[key];return `<button type="button" class="cable-chip" data-action="search-remove" data-id="${key}" aria-label="${esc(tr('Հեռացնել ֆիլտրը')+': '+label)}">${esc(label)}: ${esc(value)} <span aria-hidden="true">×</span></button>`;}).join('');
  const empty=D.ports(state).length?`<h2>${tr('Արդյունքներ չկան')}</h2><p>${tr('Փոխեք որոնման բառը կամ ֆիլտրերը։')}</p>${button(tr('Մաքրել ֆիլտրերը'),'search-clear','','primary')}`:`<h2>${tr('Պորտեր դեռ չկան')}</h2><p>${tr('Ավելացրեք ռաք և սարք՝ մալուխների ցանկը տեսնելու համար։')}</p><a class="button primary" href="#floors">${tr('Հարկեր և ռաքեր')}</a>`;
  host.innerHTML=`${chips?`<div class="cable-chips">${chips}</div>`:''}<div class="cable-result-tools"><p class="result-count" role="status" aria-live="polite">${all.length} ${tr('պորտ')} · ${all.length?page*searchPageSize+1:0}–${Math.min((page+1)*searchPageSize,all.length)}</p><div class="cable-result-controls"><label for="searchSort">${tr('Դասավորել')} <select id="searchSort" data-search-sort>${opts([['location',tr('Ըստ տեղադրության')],['cable',tr('Ըստ մալուխի')],['endpoint',tr('Ըստ սարքի անվան')],['status',tr('Խնդիրները սկզբում')]],filters.sort||'location')}</select></label><label for="searchPageSize">${tr('Տողեր')} <select id="searchPageSize" data-search-size>${opts([25,50,100].map(n=>[n,n]),searchPageSize)}</select></label></div></div>${slice.length?resultsTable(slice):`<section class="panel empty cable-empty">${empty}</section>`}${pages>1?`<nav class="cable-pagination" aria-label="${tr('Արդյունքների էջեր')}"><button class="button" data-action="prev" ${page?'':'disabled'}>${tr('← Նախորդը')}</button><span>${page+1} / ${pages}</span><button class="button" data-action="next" ${page+1<pages?'':'disabled'}>${tr('Հաջորդը →')}</button></nav>`:''}`;
}

let settingsPage='project';
const settingsPagesConfig=[
  ['project','🏢',tr('Նախագիծ'),tr('Շենքի, հարկերի և ցանցային ծառայությունների կարգավորումներ')],
  ['users','👥',tr('Օգտատերեր'),tr('PIN-եր, թիմի հասանելիություն և իրավունքներ')],
  ['data','💾',tr('Տվյալներ / Backup'),tr('Պահուստային պատճեններ, Cloud Backup և վերականգնում')],
  ['reports','📊',tr('Հաշվետվություններ'),tr('Պորտերի և մալուխների արտահանում Excel / PDF')],
  ['audit','📜',tr('Գործողությունների պատմություն'),tr('Ով, երբ և ինչ է փոխել նախագծում')],
  ['app','⚙️',tr('Հավելված'),tr('Էջի տեսք (Theme), աշխատանքային ռեժիմ և Reset')],
  ['releases','🚀',tr('Տարբերակներ'),tr('Հրապարակված տարբերակներ և փոփոխություններ')]
];
const settingsTabs=()=>`<nav class="settings-tabs" aria-label="${tr('Կարգավորումների բաժիններ')}">${settingsPagesConfig.map(([id,icon,label])=>`<button type="button" class="settings-tab ${id===settingsPage?'active':''}" data-action="settings-tab" data-id="${id}"><span class="tab-icon">${icon}</span><span>${label}</span></button>`).join('')}</nav>`;
async function loadPinUsers(){
  const host=$('#pinUsers');if(!host||host.getAttribute('aria-busy')==='true')return;
  const add=host.closest('.panel').querySelector('[data-action=pin-user-new]');add.hidden=true;host.dataset.rows='[]';
  if(accountMode()){
    host.innerHTML=`<div class="pin-users-notice"><p>${tr('Դուք անձնական հաշվի տարածքում եք։ Թիմի PIN օգտատերերը կառավարվում են ընդհանուր բազայում՝ գլխավոր PIN-ով։')}</p>${button(tr('Բացել թիմի մուտքը'),'team-login')}</div>`;return;
  }
  host.setAttribute('aria-busy','true');host.textContent=tr('Բեռնվում է…');
  try{
    const rows=await api('/api/pins');if(!host.isConnected)return;
    if(!Array.isArray(rows))throw new Error(tr('Չհաջողվեց բեռնել օգտատերերին։ Կրկին փորձեք։'));
    host.dataset.rows=JSON.stringify(rows);add.hidden=false;
    host.innerHTML=rows.map(x=>{const names=x.role==='admin'?tr('Բոլոր նախագծերը'):(x.companyIds||[]).map(id=>companies.find(c=>c.id===id)?.name).filter(Boolean).join(', ')||tr('Ոչ մի նախագիծ');return `<div class="pin-user"><span><strong>${esc(x.label)}</strong><small>${x.role==='admin'?tr('Գլխավոր PIN'):x.enabled?tr('Ակտիվ է'):tr('Արգելափակված է')} · ${esc(names)}</small><small>PIN՝ ••••••••••</small></span>${button(tr('Խմբագրել'),'pin-user-edit',x.id,'small')}</div>`;}).join('')||`<p class="hint">${tr('PIN օգտատերեր դեռ չկան։ Ավելացրեք առաջին օգտատիրոջը։')}</p>`;
  }catch(error){
    if(!host.isConnected)return;
    const restricted=error.code===403;
    host.innerHTML=`<div class="pin-users-notice" role="status"><strong>${tr(restricted?'Օգտատերերի կառավարումը սահմանափակված է':'Օգտատերերի ցանկը չբեռնվեց')}</strong><p>${tr(restricted?'Ցանկը տեսնելու և խմբագրելու համար մուտք գործեք այս բազայի գլխավոր PIN-ով։ Աշխատակցի PIN-ը կամ թիմային հաշիվը այս իրավունքը չունի։':'Չհաջողվեց բեռնել օգտատերերին։ Կրկին փորձեք։')}</p><div class="actions">${restricted&&pinEnabled?button(tr('Մուտք գլխավոր PIN-ով'),'pin-admin-login','','primary'):''}${button(tr('Կրկին փորձել'),'pin-users-retry')}</div></div>`;
  }finally{host.setAttribute('aria-busy','false');}
}
document.addEventListener('change',event=>{
  const control=event.target;
  if(!control.matches('input[type="radio"][name^="style-service-icon-"]'))return;
  const summary=control.closest('.service-icon-picker').querySelector('summary');
  summary.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${D.serviceIcon(control.value)}"/></svg>${esc(tr(D.serviceIconNames[control.value]))}`;
});
function pinUserDialog(id=''){
  const rows=JSON.parse($('#pinUsers')?.dataset.rows||'[]'),row=rows.find(x=>x.id===id),label=row?.label||'';
  if(id&&!row){loadPinUsers();return;}
  const selected=new Set(row?.companyIds||companies.map(x=>x.id)),projectAccess=row?.role==='admin'?'':`<fieldset class="pin-projects"><legend>${tr('Տեսանելի նախագծեր')}</legend>${companies.map(c=>`<label class="check pin-user-option"><input name="companyId" value="${esc(c.id)}" type="checkbox" ${selected.has(c.id)?'checked':''}> <span>${esc(c.name)}</span></label>`).join('')}</fieldset>`;
  modal(id?tr('Խմբագրել PIN օգտատիրոջը'):tr('Ավելացնել PIN օգտատեր'),input('pinUserName',tr('Օգտատիրոջ անուն'),label,'text','required maxlength="80"')+projectAccess+(id?`<label class="check pin-user-option"><input name="enabled" type="checkbox" ${row.enabled?'checked':''}> <span>${tr('Ակտիվ է')}</span></label><label class="check pin-user-option"><input name="rotate" type="checkbox"> <span>${tr('Ստեղծել նոր PIN կոդ')}</span></label>`:''),async fd=>{
    const result=await api('/api/pins',{method:id?'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,label:fd.get('pinUserName'),enabled:id?fd.has('enabled'):true,rotate:fd.has('rotate'),companyIds:fd.getAll('companyId')})});
    setTimeout(()=>{
      if(result.pin){
        modal(tr('Նոր PIN կոդ'),`<div class="personal-pin">${esc(result.pin)}</div><p class="hint">${tr('Պահպանեք կոդը․ այն այլևս չի ցուցադրվի։')}</p>`);
        if(id){const dialog=$('#dialog'),refresh=()=>{if(dialog.open)return;dialog.removeEventListener('close',refresh);loadPinUsers();};dialog.addEventListener('close',refresh);return;}
      }
      loadPinUsers();
    },0);
  });
}
let releaseCatalog=null;
function showReleaseModal(ver){
  if(!releaseCatalog)return;
  const item=releaseCatalog.versions.find(v=>v.version===ver);
  if(!item)return;
  const isCurrent=item.version===releaseCatalog.currentVersion;
  const changeList=releaseCatalog.changes(item);
  const title=releaseCatalog.title(item);
  const dateStr=releaseCatalog.date(item.date);
  const modalTitle=`v${esc(item.version)} · ${esc(title)}`;
  const modalBody=`
    <div class="release-modal-view">
      <div class="release-modal-hero">
        <div class="release-modal-meta">
          <span class="release-vtag large ${isCurrent?'active':''}">v${esc(item.version)}</span>
          ${isCurrent?`<span class="release-badge-current">${tr('Ընթացիկ ակտիվ տարբերակ')}</span>`:''}
          ${dateStr?`<span class="release-card-date">📅 ${esc(dateStr)}</span>`:''}
          <span class="release-count-pill">✨ ${changeList.length} ${tr('գրանցված փոփոխություն')}</span>
        </div>
      </div>
      <div class="release-modal-notes-title">${tr('Ինչ է փոխվել այս տարբերակում․')}</div>
      <ul class="release-modal-items">
        ${changeList.length?changeList.map((ch,i)=>`
          <li class="release-modal-item">
            <span class="release-item-bullet">${i+1}</span>
            <div class="release-item-desc">${esc(ch)}</div>
          </li>
        `).join(''):`<li class="release-modal-item"><div class="release-item-desc hint">${tr('Փոփոխությունների նկարագրություն նշված չէ')}</div></li>`}
      </ul>
    </div>
  `;
  modal(modalTitle,modalBody);
}
async function renderReleaseHistory(){
  const host=$('#releaseHistory');if(!host)return;host.innerHTML=`<p class="hint">${tr('Բեռնվում է…')}</p>`;
  try{
    const response=await fetch('/release.json',{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw new Error('Release history unavailable');
    const release=await response.json();if(!host.isConnected)return;
    const language=globalThis.RackI18n?.language||'hy',seen=new Set();
    const versions=[release,...(Array.isArray(release.history)?release.history:[])].filter(item=>{if(!item||typeof item.version!=='string'||seen.has(item.version))return false;seen.add(item.version);return true;});
    const notes=item=>item[language]||item.hy||item.en||{changes:[]};
    const changes=item=>Array.isArray(notes(item).changes)?notes(item).changes.filter(x=>typeof x==='string'):[];
    const title=item=>notes(item).title||tr('Հավելվածի թարմացում');
    const total=versions.reduce((sum,item)=>sum+changes(item).length,0);
    const date=value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'')?new Intl.DateTimeFormat(language,{year:'numeric',month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(value+'T12:00:00Z')):'';
    
    releaseCatalog={versions,currentVersion:release.version,changes,title,date};

    const summary=`<div class="release-summary"><div><span>${tr('Ընթացիկ տարբերակ')}</span><strong>v${esc(release.version)}</strong></div><div><span>${tr('Գրանցված տարբերակներ')}</span><strong>${versions.length}</strong></div><div><span>${tr('Գրանցված փոփոխություններ')}</span><strong>${total}</strong></div></div><p class="hint">${tr('Բոլոր թողարկումները մեկ էջում։ Սեղմեք ցանկացած տարբերակի վրա՝ փոփոխությունների մանրամասն պատուհանը բացելու համար։')}</p>`;

    const toolbar=`<div class="release-toolbar"><div class="release-search-wrap"><input type="search" id="releaseSearch" placeholder="${tr('Որոնել ըստ տարբերակի կամ փոփոխության…')}" aria-label="${tr('Որոնել թողարկումներ')}"></div><span class="release-search-count" id="releaseSearchCount">${versions.length} ${tr('տարբերակ')}</span></div>`;

    const cardsHtml=versions.map((item,index)=>{
      const isCurrent=item.version===release.version;
      const changeList=changes(item);
      const firstSnippet=changeList[0]||title(item);
      const dateStr=date(item.date);
      const searchBlob=(item.version+' '+(item.date||'')+' '+changeList.join(' ')+' '+title(item)).toLowerCase();
      return `<div class="release-card ${isCurrent?'is-current':''}" role="button" tabindex="0" data-action="release-modal" data-id="${esc(item.version)}" data-search="${esc(searchBlob)}">
        <div class="release-card-left">
          <span class="release-vtag ${isCurrent?'active':''}">v${esc(item.version)}</span>
          ${isCurrent?`<span class="release-badge-current">${tr('Ընթացիկ')}</span>`:''}
        </div>
        <div class="release-card-body">
          <div class="release-card-meta">
            ${dateStr?`<span class="release-card-date">📅 ${esc(dateStr)}</span>`:''}
            <span class="release-count-pill">${changeList.length} ${tr('փոփոխություն')}</span>
          </div>
          <div class="release-card-snippet">${esc(firstSnippet)}</div>
        </div>
        <div class="release-card-right">
          <button type="button" class="button small secondary release-open-btn" data-action="release-modal" data-id="${esc(item.version)}" title="${tr('Դիտել փոփոխությունները')}"><span class="btn-icon">ℹ</span><span>${tr('Փոփոխություններ')}</span></button>
        </div>
      </div>`;
    }).join('');

    host.innerHTML=summary+toolbar+`<div class="release-list" id="releaseList">${cardsHtml}</div><div class="release-empty hint" id="releaseSearchEmpty" hidden style="text-align:center;padding:32px 16px;">${tr('Համապատասխան տարբերակ չի գտնվել')}</div>`;

    const searchInput=host.querySelector('#releaseSearch');
    const searchCount=host.querySelector('#releaseSearchCount');
    const emptyEl=host.querySelector('#releaseSearchEmpty');
    const cardEls=host.querySelectorAll('.release-card');

    if(searchInput){
      searchInput.addEventListener('input',()=>{
        const q=searchInput.value.trim().toLowerCase();
        let matched=0;
        cardEls.forEach(card=>{
          const text=card.dataset.search||'';
          const ok=!q||text.includes(q);
          card.hidden=!ok;
          if(ok)matched++;
        });
        if(searchCount)searchCount.textContent=q?`${matched} / ${versions.length} ${tr('տարբերակ')}`:`${versions.length} ${tr('տարբերակ')}`;
        if(emptyEl)emptyEl.hidden=matched>0;
      });
    }

    host.querySelector('#releaseList')?.addEventListener('keydown',e=>{
      if((e.key==='Enter'||e.key===' ')&&e.target.matches('.release-card')){
        e.preventDefault();
        const ver=e.target.dataset.id;
        if(ver)showReleaseModal(ver);
      }
    });

  }catch{if(host.isConnected){host.innerHTML=`<section class="panel"><p>${tr('Չհաջողվեց բեռնել տարբերակների պատմությունը։')}</p><button type="button" class="button">${tr('Կրկին փորձել')}</button></section>`;host.querySelector('button').onclick=renderReleaseHistory;}}
}
function renderSettings(){
  const section=route().id;
  if(['project','users','data','reports','app','releases','audit'].includes(section))settingsPage=section;
  const currentTab=settingsPagesConfig.find(x=>x[0]===settingsPage)||settingsPagesConfig[0];

  if(settingsPage==='audit'){
    $('#content').innerHTML=header(tr('Կարգավորումներ'),currentTab[3])+settingsTabs()+'<section class="panel" id="auditLog" aria-live="polite"></section>';
    const host=$('#auditLog');host.textContent=tr('Բեռնվում է…');
    const load=async(before='')=>{try{const rows=await api('/api/audit'+(before?'?before='+encodeURIComponent(before):''));if(!host.isConnected)return;
      const actions={'backup.restore':'Պատճենի վերականգնում','pin.rotate':'PIN-ի փոփոխություն','pin.create':'PIN-ի ստեղծում','pin.update':'PIN-ի խմբագրում','pin.delete':'PIN-ի ջնջում','pin.login':'Մուտք PIN-ով','company.delete':'Նախագծի ջնջում','company.create':'Ընկերության ստեղծում','project.update':'Նախագծի փոփոխություն','project.move':'Ռաքերի տեղափոխում','project.copy':'Ռաքերի պատճենում'};
      host.innerHTML='<div class="table-wrap"><table><thead><tr>'+['Ամսաթիվ','Օգտատեր','IP','Գործողություն','Օբյեկտ'].map(x=>'<th>'+esc(tr(x))+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr><td>'+esc(new Date(row.created_at).toLocaleString())+'</td><td>'+esc(row.actor)+'</td><td>'+esc(row.ip)+'</td><td>'+esc(tr(actions[row.action]||row.action))+'</td><td>'+esc(row.target)+'</td></tr>').join('')+'</tbody></table></div>'+(rows.length?'':'<p>'+esc(tr('Գրառումներ չկան'))+'</p>');
      if(rows.length===100){const next=document.createElement('button');next.className='button';next.textContent=tr('Հաջորդը');next.onclick=()=>load(rows.at(-1).id);host.append(next);}
    }catch(error){if(host.isConnected)host.textContent=error.message;}};
    load();
    return;
  }

  if(settingsPage==='releases'){
    $('#content').innerHTML=header(tr('Կարգավորումներ'),currentTab[3])+settingsTabs()+'<div id="releaseHistory" aria-live="polite"></div>';
    renderReleaseHistory();
    return;
  }

  if(settingsPage==='reports'){
    const allPorts=D.ports(state);
    const totalPorts=allPorts.length;
    const usedPorts=allPorts.filter(x=>x.p.status==='used').length;
    const freePorts=allPorts.filter(x=>x.p.status==='free').length;
    const faultPorts=allPorts.filter(x=>x.p.status==='fault').length;
    const usedPct=totalPorts?Math.round((usedPorts/totalPorts)*100):0;
    const freePct=totalPorts?Math.round((freePorts/totalPorts)*100):0;
    const linkedCount=allPorts.filter(x=>x.p.switchPortId).length;
    const allNets=state.networks||[];
    const totalIps=allNets.reduce((acc,n)=>acc+(n.hosts?n.hosts.length:0),0);
    const allRacksList=racks();
    const allDevs=D.devices(state);
    const firstRackId=allRacksList[0]?.r.id;

    $('#content').innerHTML=header(tr('Կարգավորումներ'),currentTab[3],button('↓ Excel','xlsx')+button('↓ PDF','pdf','','primary'))+settingsTabs()+`
      <div class="stats" style="margin-bottom:22px">
        <div class="stat">
          <label>📊 ${tr('Ընդհանուր պորտեր')}</label>
          <strong>${totalPorts}</strong>
          <small>${allRacksList.length} ${tr('ռաք')} · ${allDevs.length} ${tr('սարք')}</small>
        </div>
        <div class="stat">
          <label>🔵 ${tr('Զբաղված պորտեր')}</label>
          <strong style="color:var(--used,#397cc4)">${usedPorts}</strong>
          <small>${usedPct}% ${tr('զբաղվածություն')}</small>
        </div>
        <div class="stat">
          <label>🟢 ${tr('Ազատ պորտեր')}</label>
          <strong style="color:var(--free,#299c72)">${freePorts}</strong>
          <small>${freePct}% ${tr('հասանելի')}</small>
        </div>
        <div class="stat">
          <label>🔴 ${tr('Անսարքություններ')}</label>
          <strong style="color:var(--fault,#d35352)">${faultPorts}</strong>
          <small>${faultPorts?tr('Ուշադրության կարիք ունի'):tr('Խնդիրներ չկան')}</small>
        </div>
      </div>

      <div class="settings-grid" style="margin-bottom:24px">
        <section class="panel">
          <div class="settings-card-head">
            <h2><span class="settings-card-icon">📑</span>${tr('Պորտերի և մալուխների աղյուսակ')}</h2>
            <span class="cable-chip">${totalPorts} ${tr('պորտ')}</span>
          </div>
          <p class="muted">${tr('Բոլոր պորտերի, մալուխների, VLAN-ների և տեղադրությունների արտահանում ընտրված ֆիլտրերով։')}</p>
          <div class="actions" style="margin-top:16px">
            ${button('↓ Excel (.xlsx)','xlsx','','primary')}
            ${button('↓ PDF Տպել','pdf')}
          </div>
        </section>

        <section class="panel">
          <div class="settings-card-head">
            <h2><span class="settings-card-icon">📋</span>${tr('Ընտրովի PDF փաստաթղթավորում')}</h2>
            <span class="cable-chip">${state.floors.length} ${tr('հարկ')}</span>
          </div>
          <p class="muted">${tr('Պաշտոնական Handover փաստաթուղթ՝ ընտրված հարկով, առանձին ռաքով, սարքերի սխեմաներով կամ հատակագծով։')}</p>
          <div class="actions" style="margin-top:16px">
            ${button(tr('📑 Ընտրովի PDF'),'selective-pdf','','primary')}
          </div>
        </section>

        <section class="panel">
          <div class="settings-card-head">
            <h2><span class="settings-card-icon">🔗</span>${tr('Կապերի քարտեզ և աուդիտ')}</h2>
            <span class="cable-chip">${linkedCount} ${tr('միացված')}</span>
          </div>
          <p class="muted">${tr('Ռաքերի կոմուտացիոն կապերի ստուգում (կապված, չկապված, կրկնված կամ սխալ կապեր) և 3D դիտում։')}</p>
          <div class="actions" style="margin-top:16px">
            ${firstRackId?`<a class="button primary" href="#connections/${encodeURIComponent(firstRackId)}">${tr('3D կապեր և ստուգում')}</a>`:`<a class="button primary" href="#floors">${tr('Հարկեր և ռաքեր')}</a>`}
            <a class="button" href="#floors">${tr('Ռաքերի ցանկ')}</a>
          </div>
        </section>

        <section class="panel">
          <div class="settings-card-head">
            <h2><span class="settings-card-icon">🌐</span>${tr('Ցանցային տեղեկագիր և IP-ներ')}</h2>
            <span class="cable-chip">${allNets.length} VLAN · ${totalIps} IP</span>
          </div>
          <p class="muted">${tr('VLAN ցանցերի, ենթացանցերի և սարքերին հատկացված IP հասցեների կառավարում ու տեղեկագիր։')}</p>
          <div class="actions" style="margin-top:16px">
            <a class="button primary" href="#networks">${tr('Ցանցեր և IP-ներ')}</a>
          </div>
        </section>
      </div>

      <section class="panel" style="margin-top:24px">
        <div class="section-head">
          <div>
            <h2><span class="settings-card-icon">🔎</span>${tr('Մալուխների և պորտերի ինտերակտիվ ցանկ')}</h2>
            <p class="hint">${tr('Որոնեք և ֆիլտրեք տվյալները։ Վերևի Excel և PDF կոճակները կարտահանեն ֆիլտրված արդյունքները։')}</p>
          </div>
          <div class="actions">
            ${button('↓ Excel','xlsx','','small')}
            ${button('↓ PDF','pdf','','small')}
          </div>
        </div>
        ${filterControls()}
        <div id="searchStats" class="cable-stats"></div>
        <div id="results"></div>
      </section>
    `;
    renderResults();
    return;
  }

  if(settingsPage==='project'){
    $('#content').innerHTML=header(tr('Կարգավորումներ'),currentTab[3],button(tr('＋ Ավելացնել հարկ'),'bulk-floors')+button(tr('Խմբագրել ընկերությունը'),'company','','primary'))+settingsTabs()+`
    <div class="settings-grid">
      <section class="panel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">🏢</span>${tr('Ընկերություն և շենք')}</h2>
          <span class="cable-chip">${esc(state.company||tr('Չի լրացվել'))}</span>
        </div>
        <p class="muted">${tr('Նախագծի գլխավոր տվյալներ, շենքի հարկեր և սարքերի քանակ։')}</p>
        <div class="stats" style="margin:14px 0">
          <div class="stat"><label>${tr('Հարկեր')}</label><strong>${state.floors.length}</strong></div>
          <div class="stat"><label>${tr('Ռաքեր')}</label><strong>${racks().length}</strong></div>
          <div class="stat"><label>${tr('Սարքեր')}</label><strong>${D.devices(state).length}</strong></div>
        </div>
        <div class="actions">
          ${button(tr('Խմբագրել ընկերությունը'),'company','','primary')}
          ${button(tr('Ավելացնել հարկեր'),'bulk-floors')}
          ${button(tr('Ջնջել նախագիծը'),'company-delete','','danger')}
        </div>
      </section>

      <section class="panel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">🖧</span>${tr('Սարքերի տեսակներ և մոդելներ')}</h2>
        </div>
        <p class="muted">${tr('Կառավարեք ցանցերում և ռաքերում օգտագործվող սարքերի տեսակները (Router, Switch, Patch panel, Server, NVR, UPS) և մոդելների տեխնիկական պարամետրերը։')}</p>
        <div class="actions">
          ${button(tr('Սարքերի տեսակներ'),'device-types')}
          ${button(tr('Մոդելների կատալոգ'),'model-catalog')}
        </div>
      </section>

      <section class="panel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">🎨</span>${tr('SVG պատկերակներ և ոճեր')}</h2>
        </div>
        <p class="muted">${tr('Ընտրեք քարտեզում և պորտերի նշանակությունների ցանկում օգտագործվող SVG պատկերակները, ծառայությունների գույները և անվանումները։')}</p>
        <div class="actions">
          ${button(tr('Խմբագրել SVG պատկերակները'),'project-style','','primary')}
        </div>
      </section>
    </div>`;
    return;
  }

  if(settingsPage==='users'){
    const canManagePin=!personal()&&cloudMode;
    $('#content').innerHTML=header(tr('Կարգավորումներ'),currentTab[3],canManagePin?button(tr('＋ Ավելացնել օգտատեր'),'pin-user-new','','primary'):'')+settingsTabs()+`
    <div class="settings-grid">
      <section class="panel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">🌐</span>${tr('Թիմի հասանելիություն')}</h2>
        </div>
        <p class="muted">${personal()?tr('Անձնական բազան հասանելի է միայն այս սարքում։'):cloudMode?tr('Այս HTTPS հասցեով բացեք հավելվածը համակարգչից կամ հեռախոսից։'):tr('Նույն ցանցում հեռախոսից կամ այլ համակարգչից բացեք այս հասցեն։ Հիմնական համակարգիչը պետք է միացված լինի։')}</p>
        <div id="networkInfo" class="network-addresses-box"><p class="hint">${tr('Բեռնվում է…')}</p></div>
        <p class="hint">${personal()?tr('Կոդ չի պահանջվում։'):cloudMode?tr('Մուտք՝ Իմ փաչ-ի հաշվով և RackMap-ի աշխատակցի թույլտվությամբ։'):tr('Տեղական հասանելիություն։ Եթե PIN-ը միացված է, մուտքագրեք աշխատակցի կոդը։')}</p>
      </section>

      ${canManagePin?`
      <section class="panel pin-users-panel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">👥</span>${tr('PIN օգտատերեր և թիմ')}</h2>
          <button type="button" class="button primary small" data-action="pin-user-new" hidden>${tr('＋ Ավելացնել օգտատեր')}</button>
        </div>
        <p class="muted">${tr('Անվանեք յուրաքանչյուր PIN-ը․ անունները կերևան LIVE ցանկում և գործողությունների մատյանում։')}</p>
        <div id="pinUsers" class="pin-users-list"><p class="hint">${tr('Բեռնվում է…')}</p></div>
      </section>`:`
      <section class="panel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">👥</span>${tr('PIN օգտատերեր և թիմ')}</h2>
        </div>
        <p class="muted">${accountMode()?tr('Դուք անձնական հաշվի տարածքում եք։ Թիմի PIN օգտատերերը կառավարվում են ընդհանուր բազայում՝ գլխավոր PIN-ով։'):tr('Տեղական անձնական ռեժիմում PIN օգտատերերի կարիք չկա։ Թիմային աշխատանքի համար միացրեք Cloud ռեժիմը։')}</p>
        <div class="actions">
          ${button(tr('Բացել թիմի մուտքը'),'team-login')}
        </div>
      </section>`}
      ${cloudMode?`
      <section class="panel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">🛡</span>${tr('Ադմին պանել')}</h2>
        </div>
        <p class="muted">${tr('Գրանցված օգտատերեր, MB ծավալ, Git ավտոմատ թարմացման կարգավորումներ և ակտիվ սեսիաների վերահսկողություն։')}</p>
        <div class="actions">
          <a class="button primary" href="/admin">${tr('Բացել Ադմին պանելը')} →</a>
        </div>
      </section>
      <section class="panel" id="accountSecurityPanel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">🔒</span>${tr('Հաշվի անվտանգություն')}</h2>
        </div>
        <div id="accountSecurityBody"><p class="hint">${tr('Բեռնվում է…')}</p></div>
      </section>`:''}
    </div>`;

    if(cloudMode){
      const secBody=$('#accountSecurityBody');
      if(secBody){
        const secSpace=accountMode()?'account':'team';
        api('/api/account/security?space='+secSpace).then(info=>{
          if(!secBody.isConnected)return;
          const sessList=info.sessions||[];
          secBody.innerHTML=`<p class="hint">${esc(info.user?.email||'')} · ${Number(info.storage?.total_mb||0).toFixed(2)} MB · ${sessList.length} ${tr('ակտիվ սեսիա')}</p>
            <div class="actions" style="margin-top:10px">
              <button type="button" class="button small primary" id="secChangePwdBtn">${tr('Փոխել գաղտնաբառը')}</button>
              <button type="button" class="button small danger" id="secRevokeOthersBtn">${tr('Ավարտել մյուս սեսիաները')}</button>
            </div>`;
          const pwdBtn=$('#secChangePwdBtn');
          if(pwdBtn)pwdBtn.onclick=()=>modal(tr('Փոխել գաղտնաբառը'),input('currentPassword',tr('Ընթացիկ գաղտնաբառ'),'','password','required minlength="1"')+input('newPassword',tr('Նոր գաղտնաբառ (12+ նիշ)'),'','password','required minlength="12"'),async fd=>{
            await api('/api/account/password?space='+secSpace,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({currentPassword:fd.get('currentPassword'),newPassword:fd.get('newPassword')})});
            toast(tr('Գաղտնաբառը փոխված է'));
          });
          const revBtn=$('#secRevokeOthersBtn');
          if(revBtn)revBtn.onclick=async()=>{
            try{
              const res=await api('/api/account/sessions/revoke-others?space='+secSpace,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
              toast(tr('Մյուս սեսիաներն ավարտված են')+` (${res.revoked||0})`);
            }catch(err){toast(err.message);}
          };
        }).catch(()=>{
          if(secBody.isConnected)secBody.innerHTML=`<p class="hint">${tr('Անձնական սեսիայի և գաղտնաբառի կարգավորումները հասանելի են հաշվով մուտք գործելու դեպքում։')}</p>`;
        });
      }
    }

    const networkInfo=$('#networkInfo');
    api('/api/network').then(x=>{
      if(!networkInfo||!networkInfo.isConnected)return;
      networkInfo.innerHTML=x.urls.map(url=>`<a class="network-address" href="${esc(url)}">${esc(url)}</a>`).join('')||(personal()?tr('<span class="hint">Թիմին միանալու համար օգտագործեք «Միացնել cloud-ը» կոճակը։</span>'):tr('<span class="hint">Ցանցային հասցե չկա։ Օգտագործեք localhost:3000։</span>'));
    }).catch(()=>{
      if(networkInfo?.isConnected)networkInfo.textContent=tr('Հասցեները չհաջողվեց ստանալ');
    });

    if(canManagePin)loadPinUsers();
    return;
  }

  if(settingsPage==='data'){
    let hasRecovery=false;try{hasRecovery=!!localStorage.getItem(recoveryKey());}catch{}
    $('#content').innerHTML=header(tr('Կարգավորումներ'),currentTab[3],button('↓ '+(state.backupFormat==='xlsx'?'Excel':'JSON'),'backup','','primary')+button(tr('Պահուստային snapshot-ներ'),'backup-snapshots'))+settingsTabs()+`
    <div class="settings-grid">
      ${!personal()&&!accountReadOnly?`<section class="panel"><div class="settings-card-head"><h2>${tr('Ներմուծել cloud-ից')}</h2></div><p class="muted">${tr('Ընտրեք այլ նախագծի հարկերն ու ռաքերը և տեղափոխեք կամ պատճենեք այս նախագծի մեջ։')}</p>${button(tr('Ընտրել նախագիծ և ռաքեր'),'project-import','','primary')}</section>`:''}
      <section class="panel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">☁️</span>${tr('Ավտոմատ cloud backup')}</h2>
        </div>
        <p class="muted">${tr('Պահպանում է 72 ժամվա ամենժամյա snapshot-ներ MySQL բազայում՝ պատահական կորստից պաշտպանելու համար։')}</p>
        <div id="backupCloudStatus"><p class="hint">${tr('Բեռնվում է…')}</p></div>
      </section>

      <section class="panel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">📦</span>${tr('Պահուստային պատճեններ')}</h2>
        </div>
        <p class="muted">${tr('Excel կամ JSON պատճենը պահպանում է ամբողջ շենքը, կապերը և ռաքերի լուսանկարները։')}</p>
        <div class="actions">
          ${button('↓ '+(state.backupFormat==='xlsx'?'Excel':'JSON'),'backup','','primary')}
          ${button(tr('↓ Բոլոր ընկերությունների բազան'),'backup-all')}
          ${button(tr('Վերականգնել ֆայլից'),'restore')}
          ${hasRecovery?button(tr('Չպահված տարբերակ'),'recovery'):''}
        </div>
        <input type="file" id="restoreInput" accept=".json,.xlsx,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden>
      </section>

      <section class="panel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">⏱️</span>${tr('Ավտոմատ պահպանում և պատմություն')}</h2>
        </div>
        <p class="muted">${autoSaveEnabled?tr('Փոփոխությունները ավտոմատ պահպանվում են։'):tr('Փոփոխությունները կպահվեն միայն «Պահպանել» կոճակը սեղմելուց հետո։')}</p>
        <div class="actions">
          ${button(autoSaveEnabled?tr('Անջատել ավտոմատ պահպանումը'):tr('Միացնել ավտոմատ պահպանումը'),'toggle-auto-save')}
          ${button(tr('Դիտել տարբերակները'),'history')}
        </div>
      </section>

      <section class="panel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">🗄️</span>${tr('Բազայի պահպանում')}</h2>
        </div>
        <p class="muted">${personal()?tr('Անձնական տվյալները պահվում են այս բրաուզերի հիշողությունում։ Պահպանեք նաև JSON պատճենը։'):cloudMode?tr('Տվյալները պահվում են MySQL բազայում՝ ծրագրի թարմացումներից անկախ։ JSON պատճենը ներբեռնեք պահուստավորման համար։'):tr('Բազան պահվում է ծրագրի կոդից առանձին։ Գործարկման և կառուցվածքի փոփոխության ժամանակ ստեղծվում է ստուգված պատճեն։')}</p>
        <div id="storageInfo" class="hint">${tr('Բեռնվում է…')}</div>
      </section>
    </div>`;

    const storageInfo=$('#storageInfo'),backupCloudStatus=$('#backupCloudStatus');
    api('/api/storage').then(x=>{
      if(storageInfo?.isConnected)storageInfo.innerHTML=tr`<strong>Բազա</strong><div class="storage-path">${esc(x.database)}</div><strong>Ավտոմատ պատճեններ</strong><div class="storage-path">${esc(tr(x.backups))}</div>`;
    }).catch(()=>{
      if(storageInfo?.isConnected)storageInfo.textContent=tr('Չհաջողվեց ստանալ բազայի տվյալները');
    });

    api('/api/backup/status').then(res=>{
      if(!backupCloudStatus?.isConnected)return;
      const snapBtn=`<div class="actions" style="margin-top:10px">${button(tr('Պահուստային snapshot-ների ցանկ'),'backup-snapshots','','small')}</div>`;
      if(!res||!res.ok){
        backupCloudStatus.innerHTML=`<div class="backup-status-badge warning">● ${esc(tr('Անջատված է'))}</div><p class="hint">${esc(res?.error||tr('Տեղական ռեժիմում cloud backup-ը անջատված է'))}</p>${snapBtn}`;
        return;
      }
      const healthy=res.healthy, enabled=res.enabled!==false;
      const badgeClass=healthy?'healthy':'warning';
      const statusText=healthy?tr('Ակտիվ (ամենժամյա)'):enabled?tr('Սպասում է առաջին backup-ին'):tr('Անջատված է');
      const lastDate=res.last_backup?new Date(res.last_backup).toLocaleString(globalThis.RackI18n?.language==='hy'?'hy-AM':globalThis.RackI18n?.language==='ru'?'ru-RU':'en-US'):tr('Դեռ չկա');
      const nextCheckDate=new Date(Math.ceil((Date.now()+60000)/3600000)*3600000).toLocaleTimeString(globalThis.RackI18n?.language==='hy'?'hy-AM':globalThis.RackI18n?.language==='ru'?'ru-RU':'en-US');
      backupCloudStatus.innerHTML=`<div class="backup-status-badge ${badgeClass}">● ${esc(statusText)}</div><p class="hint"><strong>${tr('Վերջին backup')}՝</strong> ${esc(lastDate)}</p><p class="hint"><strong>${tr('Հաջորդ ստուգումը')}՝</strong> ${esc(nextCheckDate)}</p><p class="hint"><strong>${tr('Պահպանման ժամկետ')}՝</strong> ${res.retentionHours||72} ${tr('ժամ (ավտոմատ հեռացում)')}</p>${snapBtn}`;
    }).catch(()=>{
      if(backupCloudStatus?.isConnected)backupCloudStatus.innerHTML=`<div class="backup-status-badge warning">● ${esc(tr('Անջատված է'))}</div><p class="hint">${esc(tr('Տեղական ռեժիմ կամ կապ չկա'))}</p><div class="actions" style="margin-top:10px">${button(tr('Պահուստային snapshot-ների ցանկ'),'backup-snapshots','','small')}</div>`;
    });
    return;
  }

  if(settingsPage==='app'){
    $('#content').innerHTML=header(tr('Կարգավորումներ'),currentTab[3],button(tr('Reset · Մաքրել'),'app-reset','','danger'))+settingsTabs()+`
    <div class="settings-grid">
      <section class="panel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">🌓</span>${tr('Էջի տեսքը')}</h2>
        </div>
        ${select('themePreference',tr('Էջի տեսքը'),[['auto',tr('Ավտոմատ՝ ըստ ժամի')],['light',tr('Միշտ բաց')],['dark',tr('Միշտ մուգ')]],RackTheme.preference)}
        <p class="hint">${tr('Գիշերային ռեժիմը միանում է 20:00–07:00՝ այս սարքի տեղական ժամով։ Վերևի կոճակով փոփոխությունը գործում է մինչև հաջորդ ավտոմատ անցումը։')}</p>
      </section>

      <section class="panel storage-mode">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">💼</span>${accountMode()?tr('Անձնական · cloud'):tr('Աշխատանքային տարածք')}</h2>
        </div>
        <p class="muted">${accountMode()?tr('Միայն ձեր հաշվի ընկերություններն ու պատճենները։ Թիմի ընդհանուր բազան առանձին է։'):esc(state.company||tr('Ընդհանուր բազա'))}</p>
        <div class="actions">
          ${button(tr('Ինչպե՞ս եք ցանկանում աշխատել'),'workspace-choice')}
          ${accountMode()&&!accountReadOnly?button(tr('Փոխարինել անձնական PIN-ը'),'account-pin-new'):''}
        </div>
      </section>

      <section class="panel danger-panel">
        <div class="settings-card-head">
          <h2><span class="settings-card-icon">⚠️</span>${tr('Reset · Մաքրել հավելվածը')}</h2>
        </div>
        <p class="muted">${tr('Մաքրել միայն այս բրաուզերի տվյալներն ու մուտքը։ Cloud-ի տվյալները չեն ջնջվում։')}</p>
        <div class="actions">
          ${button(tr('Reset · Մաքրել հավելվածը'),'app-reset','','danger')}
        </div>
      </section>
    </div>`;
    $('#themePreference').onchange=e=>RackTheme.setPreference(e.target.value);
    return;
  }
}
function modal(title,body,onSubmit,extras=''){
  const dlg=$('#dialog');if(dlg.open)dlg.close();dialogSubmit=onSubmit;
  dlg.innerHTML=tr`<div class="dialog-heading"><h2 id="dialogTitle">${esc(title)}</h2><button class="close" data-action="close" aria-label="${esc(tr('Փակել'))}">×</button></div>${onSubmit?'<form id="modalForm">':''}${body}<div class="form-error" id="formError" hidden></div><div class="form-actions">${extras}${button(tr('Փակել'),'close')}${onSubmit?tr('<button class="button primary" type="submit">Պահպանել</button>'):''}</div>${onSubmit?'</form>':''}`;
  if(onSubmit)$('#modalForm').onsubmit=async e=>{e.preventDefault();const b=e.submitter||e.target.querySelector('button[type=submit]');b.disabled=true;try{await dialogSubmit(new FormData(e.target));dlg.close();toast(tr('Փոփոխությունն ընդունված է'));}catch(err){$('#formError').hidden=false;$('#formError').textContent=tr(err.message);}finally{b.disabled=false;}};
  dlg.showModal();
}
function pauseForReset(){
  stopLive();resetInProgress=true;ready=false;modeBusy=true;
  clearTimeout(saveTimer);clearTimeout(portTimer);
}
function resetAppDialog(){
  if(demoMode){location.reload();return;}
  modal(tr('Reset · Մաքրել հավելվածը'),`<p>${tr('Կջնջվեն այս բրաուզերի բոլոր տեղային ընկերությունները, պատմությունը, չպահված փոփոխություններն ու կարգավորումները։ Նախ ներբեռնեք անհրաժեշտ պատճենները։')}</p><p>${tr('Cloud-ի և սերվերի բազաները չեն փոխվի։ Անցանց դեպքում մուտքը կփակվի ինտերնետը վերականգնվելիս։')}</p><label><input type="checkbox" name="confirmReset" required> ${tr('Հաստատում եմ այս սարքի տեղային տվյալների մաքրումը')}</label>`,async()=>{
    pauseForReset();
    if(saving)await saving;
    await AppReset.reset();
    dirty=false;portDraftDirty=false;portDraft=null;state=D.empty();
    location.replace(location.pathname);
  });
  $('#modalForm button[type=submit]').textContent=tr('Մաքրել և սկսել նորից');
  $('#modalForm button[type=submit]').className='button danger';
}
async function logoutWorkspace(){
  if(demoMode){location.assign('/');return;}
  if(modeBusy||companyBusy||resetInProgress)return;
  if(ready&&!await save())return;
  if(resetInProgress)return;
  if(dirty||portDraftDirty)recovery();
  pauseForReset();
  mapController?.destroy();mapController=null;sceneController?.destroy();sceneController=null;
  dirty=false;portDraftDirty=false;portDraft=null;state=D.empty();
  selectedPortId='';selectedPortIds.clear();companies=[];accountUserId='';accountReadOnly=false;
  $('#companyLabel').textContent=tr('Իմ փաչ');$('#companySelect').innerHTML='';
  $('#breadcrumb').textContent='';$('#connectionBanner').hidden=true;$('#onlineCount').hidden=true;
  renderWelcome();$('#content').inert=true;
  await AppReset.logout();
  location.replace(location.pathname);
}
window.addEventListener('storage',event=>{
  if(demoMode)return;
  if(event.key===AppReset.logoutKey&&event.newValue){
    if(dirty||portDraftDirty)recovery();
    pauseForReset();location.replace(location.pathname);return;
  }
  if(event.key===AppReset.startedKey&&event.newValue){pauseForReset();toast(tr('Հավելվածը մաքրվում է…'));}
  if(event.key===AppReset.finishedKey&&event.newValue){dirty=false;portDraftDirty=false;location.replace(location.pathname);}
});
window.addEventListener('online',()=>{if(!demoMode)AppReset.ensureSessionCleared().catch(()=>{});});
function confirmAction(title,description,action){modal(title,`<p>${esc(description)}</p>`,async()=>action());}
function floorModal(id){const f=state.floors.find(x=>x.id===id);modal(f?tr('Խմբագրել հարկը'):tr('Նոր հարկ'),input('name',tr('Հարկի անվանում'),f?.name||'','text','required maxlength="200"'),fd=>commit(s=>{if(f)s.floors.find(x=>x.id===id).name=fd.get('name').trim();else s.floors.push({id:uid(),name:fd.get('name').trim(),racks:[]});}),f?button(tr('Ջնջել հարկը'),'floor-delete',id,'danger'):'');}
function rackModal(id,floorId){
  const found=findRack(id),r=found?.r;
  const currentFloorId=found?.f.id||floorId||state.floors[0]?.id;
  const currentFloor=state.floors.find(f=>f.id===currentFloorId);
  const otherRacks=racks().filter(x=>x.f.id!==currentFloorId&&!(currentFloor?.linkedRackIds||[]).includes(x.r.id));
  const linkSelect=!r&&otherRacks.length?`<div class="field full">${select('linkedRackId',tr('Կամ կցել առկա ռաք այլ հարկից'),[['',tr('— Ստեղծել նոր ռաք այս հարկում —')],...otherRacks.map(({r:rk,f:fl})=>[rk.id,`${rk.name} (${fl.name} · ${rk.u}U)`])],'')}</div>`:'';
  const linkHint=!r&&otherRacks.length?`<p class="hint full" id="linkedRackHint" hidden style="margin-top:-6px">${esc(tr('Ընտրված ռաքը կկցվի այս հարկին որպես սպասարկող ռաք։ Կարող եք օգտագործել դրա պորտերն ու սարքերը այս հարկի հատակագծում։'))}</p>`:'';
  modal(r?tr('Խմբագրել ռաքը'):tr('Նոր ռաք'),`<div class="form-grid">${linkSelect}${linkHint}<div class="field" id="rackNameField">${input('name',tr('Ռաքի անվանում'),r?.name||'','text','required maxlength="200"')}</div>${select('floorId',tr('Տեղադրման հարկ'),state.floors.map(f=>[f.id,f.name]),currentFloorId)}<div class="field" id="presetField">${select('preset',tr('Պատրաստի չափ'),[['',tr('Հատուկ չափ')],...[6,9,12,24,42].map(n=>[n,n+'U'])],r?.u||24)}</div><div class="field" id="uField">${input('u',tr('Ռաքի բարձրություն U'),r?.u||24,'number','required min="1" max="60"')}</div><div class="field full" id="locationField">${input('location',tr('Տեղադրության նկարագրություն'),r?.location||'','text',tr('maxlength="200" placeholder="Օրինակ՝ միջանցքի աջ կողմ"'))}</div></div>`,fd=>commit(s=>{
    const target=s.floors.find(f=>f.id===fd.get('floorId'));
    const linkedRackId=fd.get('linkedRackId');
    if(!r&&linkedRackId){
      target.linkedRackIds=target.linkedRackIds||[];
      if(!target.linkedRackIds.includes(linkedRackId))target.linkedRackIds.push(linkedRackId);
      toast(tr('Ռաքը հաջողությամբ կցվեց հարկին'));
      return;
    }
    if(r){
      let source=s.floors.find(f=>f.racks.some(x=>x.id===id));
      const edit=source.racks.find(x=>x.id===id);
      Object.assign(edit,{name:fd.get('name').trim(),u:+fd.get('u'),location:fd.get('location').trim()});
      if(source.id!==target.id){
        source.racks=source.racks.filter(x=>x.id!==id);
        target.racks.push(edit);
      }
    }else target.racks.push({id:uid(),name:fd.get('name').trim(),u:+fd.get('u'),location:fd.get('location').trim(),photo:'',devices:[]});
  }),r?button(tr('Ջնջել ռաքը'),'rack-delete',id,'danger'):'');
  $('#preset')?.addEventListener('change',e=>{if(e.target.value)$('#u').value=e.target.value;});
  const linkedSelect=$('#linkedRackId');
  if(linkedSelect){
    linkedSelect.onchange=e=>{
      const isLinked=!!e.target.value;
      const nameInput=$('#name');if(nameInput)nameInput.required=!isLinked;
      const uInput=$('#u');if(uInput)uInput.required=!isLinked;
      $('#rackNameField')?.classList.toggle('disabled-field',isLinked);
      $('#presetField')?.classList.toggle('disabled-field',isLinked);
      $('#uField')?.classList.toggle('disabled-field',isLinked);
      $('#locationField')?.classList.toggle('disabled-field',isLinked);
      const hint=$('#linkedRackHint');if(hint)hint.hidden=!isLinked;
    };
  }
}
function deviceModal(id,rackId,position,preset={}){const found=findDevice(id),d=found?.d;
  const allRacksList=racks();
  const defaults=d||preset;
  const currentType=defaults?.type||'panel';
  const rackWithSpace=allRacksList.find(({r:candidate})=>{
    const h=defaults?.height||1;
    return Array.from({length:candidate.u},(_,i)=>candidate.u-i).some(pos=>pos+h-1<=candidate.u&&!candidate.devices.some(device=>pos<device.pos+device.height&&pos+h>device.pos));
  })?.r;
  const r=found?.r||findRack(rackId)?.r||(!id&&!rackId?(rackWithSpace||allRacksList[0]?.r):null);
  if(!r){
    if(allRacksList.length===0){toast(tr('Սարք ավելացնելու համար նախ ստեղծեք ռաք։'));location.hash='floors';return;}
    return;
  }
  const catalog=!id&&!rackId;
  let initialName=d?.name||'';
  if(!initialName){
    if(preset?.name&&!D.devices(state).some(x=>x.d.name.trim().toLowerCase()===preset.name.trim().toLowerCase())){
      initialName=preset.name;
    }else{
      initialName=D.nextDeviceName(currentType,state);
    }
  }
  const defaultModelType=defaults?.modelType||(currentType==='switch'?'none':'');
  const existingPortCount=defaults.portList?defaults.portList.length-(defaults.sfpCount||0):(currentType==='router'?8:['organizer','shelf'].includes(currentType)?1:24);
  const initialCustomPortCount=[4,6,8,12,16,24,48].includes(existingPortCount)?'':existingPortCount;
  const nextPosition=position||Array.from({length:r.u},(_,i)=>r.u-i).find(u=>!r.devices.some(d=>u>=d.pos&&u<d.pos+d.height))||1;
  const nets=D.networks(state),linked=d?D.hostsForDevice(state,d.id):[],first=linked[0];
  const curRackDevices=r?.devices||[];
  const defaultColor=d?.color||(defaults?.color&&defaults.color!=='#397c78'?defaults.color:D.autoDeviceColor(currentType,curRackDevices.filter(x=>x.type===currentType).length));
  const typeTitle=D.deviceTypes(state).find(([t])=>t===currentType)?.[1]||tr('Սարք');
  modal(d?tr('Խմբագրել սարքը'):tr('Նոր սարք'),tr`<div class="form-grid">${catalog?select('targetRack',tr('Ռաք'),racks().map(({r,f})=>[r.id,`${f.name} / ${r.name}`]),r.id):''}${input('name',tr('Սարքի անվանում'),initialName,'text',tr('required maxlength="200" placeholder="SW-01 կամ USW-24"'))}${select('type',tr('Սարքի տեսակ'),D.deviceTypes(state),currentType)}${input('model',tr('Սարքի մոդել'),defaults?.model||'','text','maxlength="200" list="knownDeviceModels" placeholder="MikroTik / UniFi / Cisco"')}${select('modelType',tr('Սվիչի մոդելի տեսակ'),[['none',tr('Առանց PoE')],['poe','PoE'],['poe-plus','PoE+']],defaultModelType||'none')}${input('pos',tr('Սկզբնական U դիրք ներքևից'),d?.pos||nextPosition,'number',`required min="1" max="${r.u}"`)}${input('height',tr('Բարձրություն U'),defaults?.height||1,'number',`required min="1" max="${r.u}"`)}${select('count',tr('Հիմնական պորտերի քանակ'),[],existingPortCount)}${input('customCount',tr('Այլ քանակ / ձեռքով'),initialCustomPortCount,'number','min="1" max="96" step="1" placeholder="1–96"')}${input('sfpCount',tr('Օպտիկական SFP պորտեր'),defaults?.sfpCount||0,'number','required min="0" max="32" step="1"')}<div class="field"><label for="color">${typeTitle}-ի գույնը 3D-ում</label><input id="color" name="color" type="color" value="${esc(defaultColor)}" required></div>${!d?select('initialStatus',tr('Նոր պորտերի սկզբնական վիճակ'),Object.keys(D.statuses).map(key=>[key,D.statusLabel(state,key)]),'free')+select('initialService',tr('Նոր պորտերի նշանակություն'),D.serviceEntries(state).map(([key])=>[key,D.serviceLabel(state,key)]),''):''}<div class="field full model-save-option"><label><input type="checkbox" name="saveModel"> ${tr('Պահպանել այս մոդելը իմ կատալոգում')}</label><p class="hint">${tr('Մոդելը չկա՞ ցանկում։ Գրեք ձեր մոդելը և ընտրեք պորտերը։ Ձեռքով փոխած արժեքները պահպանվում են։')}</p></div><datalist id="knownDeviceModels">${[...new Set(D.devices(state).map(x=>x.d.model).filter(Boolean))].map(model=>`<option value="${esc(model)}"></option>`).join('')}</datalist><datalist id="heights"><option value="1"><option value="2"><option value="4"></datalist><datalist id="portCounts"><option value="12"><option value="24"><option value="48"></option></datalist>
  <div class="field full"><p class="hint">${nets.length?tr('Սարքի IP-ն, մուտքանունը և գաղտնաբառը պահվում են ընտրված VLAN ցանցում։'):tr('Նախ «Ցանցեր» բաժնում ավելացրեք VLAN։')}</p></div>
  ${nets.length?select('hostNetworkId',tr('Ցանց'),[['',tr('Չնշել')],...nets.map(n=>[n.id,networkLabel(n)])],first?.n.id||'')+input('hostIp',tr('Սարքի IP'),first?.h.ip||'','text',tr('maxlength="200" placeholder="192.168.10.2" inputmode="decimal" autocomplete="off"'))+input('hostUsername',tr('Մուտքանուն'),first?.h.username||'','text','maxlength="200" autocomplete="off"')+secretInput('hostPassword',tr('Գաղտնաբառ'),first?.h.password||'','autocomplete="new-password"'):''}</div><p class="form-note">${tr('Սվիչի համար ընտրեք PoE, PoE+ կամ առանց PoE։')}</p>`,fd=>commit(s=>{
    const rr=s.floors.flatMap(f=>f.racks).find(x=>x.id===(catalog?fd.get('targetRack'):r.id));if(!rr)throw new Error(tr('Ռաքը չի գտնվել'));const edit=d?rr.devices.find(x=>x.id===id):{id:uid(),portList:[]};
    const isPassive=['organizer','shelf'].includes(fd.get('type'));
    const selectedCount=String(fd.get('count')||'');
    const count=isPassive?1:(selectedCount==='custom'?Number(fd.get('customCount')):Number(selectedCount));
    if(!Number.isInteger(count)||count<(D.isNetworkDevice({type:fd.get('type')})?0:1)||count>96)throw new Error(tr('Պորտերի քանակը պետք է լինի 1–96'));
    const sfpCount=D.isNetworkDevice({type:fd.get('type')})?+fd.get('sfpCount'):0;
    if(!Number.isInteger(sfpCount)||sfpCount<0||sfpCount>32||count+sfpCount<1||count+sfpCount>96)throw new Error(tr('Պորտերի ընդհանուր քանակը պետք է լինի 1–96'));
    const previousSfp=edit.sfpCount||0,split=edit.portList.length-previousSfp,copper=edit.portList.slice(0,split),optical=edit.portList.slice(split);
    const removed=[...copper.slice(count),...optical.slice(sfpCount)];if(removed.some(p=>p.status!=='free'||p.endpointName||p.cable||p.floorId||p.door||p.side||p.room||p.notes||p.service||p.vlan||p.switchPortId||(s.floorPlans||[]).some(plan=>plan.markers.some(m=>m.portId===p.id))||D.ports(s).some(x=>x.p.switchPortId===p.id)))throw new Error(tr('Հեռացվող պորտերում կան տվյալներ կամ կապեր։ Նախ մաքրեք դրանք։'));
    if(d&&d.type!==fd.get('type')&&edit.portList.some(p=>p.switchPortId||D.ports(s).some(x=>x.p.switchPortId===p.id)))throw new Error(tr('Կապված սարքի տեսակը փոխելուց առաջ անջատեք կապերը։'));
    const nameStr=String(fd.get('name')||'').trim();
    if(!nameStr)throw new Error(tr('Անվանումը պարտադիր է'));
    const nameConflict=s.floors.flatMap(f=>f.racks).flatMap(r=>r.devices).find(x=>x.id!==edit.id&&x.name.trim().toLowerCase()===nameStr.toLowerCase());
    if(nameConflict)throw new Error(tr`«${nameStr}» անվանումով սարք արդեն գոյություն ունի։ Ընտրեք այլ անվանում։`);
    const posNum=+fd.get('pos'),heightNum=+fd.get('height');
    const posConflict=rr.devices.find(x=>x.id!==edit.id&&posNum<x.pos+x.height&&posNum+heightNum>x.pos);
    if(posConflict)throw new Error(tr`U${posNum} դիրքն արդեն զբաղված է (${posConflict.name})։ Ընտրեք ազատ U դիրք։`);
    Object.assign(edit,{name:nameStr,type:fd.get('type'),model:String(fd.get('model')||'').trim(),sfpCount,modelType:fd.get('type')==='switch'?String(fd.get('modelType')||'none'):'',pos:posNum,height:heightNum,color:fd.get('color')});
    const makePort=()=>({...D.port(1,uid()),...(!d?{status:fd.get('initialStatus'),service:fd.get('initialService')}:{})});
    edit.portList=[...Array.from({length:count},(_,i)=>copper[i]||makePort()),...Array.from({length:sfpCount},(_,i)=>optical[i]||makePort())].map((p,i)=>({...p,number:i+1}));if(!d)rr.devices.push(edit);
    if(fd.get('saveModel'))D.saveDeviceModel(s,{type:edit.type,name:edit.model,ports:count,height:edit.height,sfp:sfpCount,modelType:edit.modelType});
    const networkId=String(fd.get('hostNetworkId')||'').trim(),ip=String(fd.get('hostIp')||'').trim(),username=String(fd.get('hostUsername')||'').trim(),password=String(fd.get('hostPassword')||'');
    if(networkId&&ip){
      const net=ensureNetworks(s).find(x=>x.id===networkId);if(!net)throw new Error(tr('Ցանցը չի գտնվել'));
      const existing=net.hosts.find(h=>h.deviceId===edit.id)||(first&&first.n.id===networkId?net.hosts.find(h=>h.id===first.h.id):null);
      if(existing)Object.assign(existing,{name:edit.name,ip,username,password,deviceId:edit.id});
      else net.hosts.push({id:uid(),name:edit.name,ip,username,password,deviceId:edit.id});
    }else if(!networkId&&ip){
      throw new Error(tr('Ընտրեք ցանցը և գրեք սարքի IP-ն։'));
    }else if(networkId&&!ip&&first&&first.n.id===networkId){
      const net=ensureNetworks(s).find(x=>x.id===networkId);
      if(net)net.hosts=net.hosts.filter(h=>h.deviceId!==edit.id&&h.id!==first.h.id);
    }
  }),d?button(tr('Ջնջել սարքը'),'device-delete',id,'danger'):'');
  $('#name').closest('.field').before?.($('#type').closest('.field'));
  const setPortChoices=(preferred)=>{
    const curType=$('#type')?.value||'panel';
    const counts=[...(D.isNetworkDevice({type:curType})?[0,1,2,3,5,10]:[]),4,6,8,12,16,24,32,48,52].sort((a,b)=>a-b);
    const defaultCount=curType==='router'?8:['organizer','shelf'].includes(curType)?1:24;
    const preferredNumber=Number(preferred),hasPreferred=preferred!==undefined&&Number.isInteger(preferredNumber)&&preferredNumber>=(D.isNetworkDevice({type:curType})?0:1),custom=hasPreferred&&!counts.includes(preferredNumber),chosen=custom?'custom':hasPreferred?preferredNumber:defaultCount;
    $('#count').innerHTML=opts([...counts.map(n=>[n,n+tr(' պորտ')]),['custom',tr('Այլ քանակ / ձեռքով')]],chosen);
    const customField=$('#customCount')?.closest('.field'),customInput=$('#customCount');
    if(customField)customField.hidden=!custom;
    if(customInput){customInput.min=D.isNetworkDevice({type:curType})?'0':'1';customInput.disabled=!custom;customInput.required=custom;if(custom&&(!customInput.value||Number(customInput.value)!==preferredNumber))customInput.value=custom?preferredNumber:'';}
    $('#count').onchange=()=>{const selected=$('#count').value==='custom';if(customField)customField.hidden=!selected;if(customInput){customInput.required=selected;customInput.disabled=!selected;}};
  };
  setPortChoices(defaults.portList?defaults.portList.length-(defaults.sfpCount||0):(currentType==='router'?8:['organizer','shelf'].includes(currentType)?1:24));
  const syncTypeFields=()=>{
    const curType=$('#type')?.value||'panel';
    const isSwitch=curType==='switch';
    const isRouter=curType==='router';
    const isPanel=curType==='panel';
    const isPassive=['organizer','shelf'].includes(curType);
    const canHaveSfp=D.isNetworkDevice({type:curType});

    for(const [elemId,visible] of [['modelType',isSwitch],['sfpCount',canHaveSfp]]){
      const el=$('#'+elemId);
      if(el){
        el.disabled=!visible;
        const f=el.closest?.('.field');
        if(f)f.hidden=!visible;
      }
    }
    if(!isSwitch&&$('#modelType'))$('#modelType').value='';
    else if(isSwitch&&$('#modelType')&&!$('#modelType').value)$('#modelType').value='none';
    if(!canHaveSfp&&$('#sfpCount'))$('#sfpCount').value='0';

    const formNote=typeof document!=='undefined'&&document.querySelector?document.querySelector('#dialog .form-note'):null;
    if(formNote)formNote.hidden=!isSwitch;

    const countField=$('#count')?.closest?.('.field');
    if(countField)countField.hidden=isPassive;
    const customCountField=$('#customCount')?.closest?.('.field');
    if(customCountField&&isPassive)customCountField.hidden=true;

    [$('#hostNetworkId'),$('#hostIp'),$('#hostUsername'),$('#hostPassword')].forEach(el=>{
      const f=el?.closest?.('.field');
      if(f)f.hidden=isPassive;
    });

    const colorField=$('#color')?.closest?.('.field');
    const colorLabel=colorField?.querySelector?.('label')||(typeof document!=='undefined'&&document.querySelector?document.querySelector('label[for="color"]'):null);
    if(colorLabel){
      const currentTitle=D.deviceTypes(state).find(([t])=>t===curType)?.[1]||tr('Սարք');
      colorLabel.textContent=tr`${currentTitle}-ի գույնը 3D-ում`;
    }
    const colorInput=$('#color');
    if(colorInput&&!d){
      const sameCount=(r?.devices||[]).filter(x=>x.type===curType).length;
      colorInput.value=D.autoDeviceColor(curType,sameCount);
    }

    const nameInput=$('#name');
    if(nameInput&&(!nameInput.value||['PP-01 կամ SW-01','RT-01','SW-01','PP-01'].some(p=>nameInput.value===p))){
      if(isRouter)nameInput.placeholder='RT-01 կամ CCR2004';
      else if(isSwitch)nameInput.placeholder='SW-01 կամ USW-24';
      else if(isPanel)nameInput.placeholder='PP-01 կամ ODF-01';
      else if(curType==='server')nameInput.placeholder='SRV-01';
      else if(curType==='nvr')nameInput.placeholder='NVR-01';
      else if(curType==='ups')nameInput.placeholder='UPS-01';
      else if(curType==='organizer')nameInput.placeholder='ORG-01';
      else if(curType==='shelf')nameInput.placeholder='SHELF-01';
      else nameInput.placeholder='DEV-01';
    }

    const modelInput=$('#model');
    if(modelInput){
      if(isRouter)modelInput.placeholder='MikroTik CCR / Cisco ISR / UniFi Gateway';
      else if(isSwitch)modelInput.placeholder='Cisco Catalyst / UniFi USW / MikroTik CRS';
      else if(isPanel)modelInput.placeholder='Cat6 UTP / Cat6A FTP / ODF';
      else if(curType==='server')modelInput.placeholder='Dell PowerEdge / HPE ProLiant';
      else if(curType==='nvr')modelInput.placeholder='Hikvision / Dahua NVR';
      else if(curType==='ups')modelInput.placeholder='APC Smart-UPS / Eaton';
      else modelInput.placeholder='MikroTik / Cisco / Ubiquiti';
    }
  };
  $('#model').closest('.field').insertAdjacentHTML('beforebegin',`<fieldset class="device-catalog field full"><legend>${tr('Ընտրեք սարքը')}</legend><div class="form-grid">${select('modelBrand',tr('Արտադրող'),[['',tr('Բոլոր արտադրողները')]],'')}${select('catalogPorts',tr('Մոդելի պորտերի քանակ'),[['',tr('Բոլորը')],...[0,4,5,8,12,16,24,48].map(n=>[n,n+tr(' պորտ')])],'')}${select('catalogPoe',tr('PoE սնուցում'),[['',tr('Բոլորը')],['none',tr('Առանց PoE')],['poe',tr('PoE / PoE+')]],'')}${input('modelSearch',tr('Որոնել մոդել'),'','search',`placeholder="${esc(tr('Արտադրող, մոդել, 24p, PoE…'))}" autocomplete="off"`)}<div class="full">${select('modelPreset',tr('Մոդելների կատալոգ'),[['',tr('Սեփական մոդել / ձեռքով')]],'')}</div></div><p class="hint" id="modelInfo" role="status"></p></fieldset>`);
  const updateBrands=()=>{
    const models=D.searchDeviceModels($('#type').value,'',state),brands=[...new Set(models.map(m=>D.modelBrand(m.name)))].sort();
    const current=$('#modelBrand').value;$('#modelBrand').innerHTML=opts([['',tr('Բոլոր արտադրողները')],...brands.map(b=>[b,b])],brands.includes(current)?current:'');
    const counts=[...new Set([0,4,5,8,12,16,24,48,...models.map(m=>m.ports)])].sort((a,b)=>a-b);
    $('#catalogPorts').innerHTML=opts([['',tr('Բոլորը')],...counts.map(n=>[n,n+tr(' պորտ')])],$('#catalogPorts').value||'');
    $('#catalogPoe').closest('.field').hidden=$('#type').value!=='switch';
    $('#catalogPoe').title=tr('PoE-ն ցանցային մալուխով նաև սնուցում է միացված սարքը։ Առանց PoE-ի միացված սարքը սնուցվում է առանձին։');
  };
  const showModelInfo=()=>{
    const m=D.searchDeviceModels($('#type').value,'',state).find(m=>m.name.toLowerCase()===$('#model').value.trim().toLowerCase());
    $('#modelInfo').textContent=m?[m.ports+tr(' պորտ'),m.sfp?m.sfp+' '+(m.uplink||'SFP'):'',m.height+'U',$('#type').value==='switch'?(m.poe?(m.modelType==='poe-plus'||m.name.includes('PoE+')?'PoE+':'PoE'):tr('Առանց PoE')):'',m.poeBudget?tr('PoE ընդհանուր հզորություն')+': '+m.poeBudget+' W':''].filter(Boolean).join(' · '):tr('Ընտրեք արտադրողը, պորտերի քանակը և մոդելը։ Եթե մոդելը չկա, լրացրեք ձեռքով։');
  };
  const updateKnownModels=()=>{
    const curType=$('#type').value;
    const allModels=D.filterDeviceModels(curType,{brand:$('#modelBrand').value,ports:$('#catalogPorts').value,poe:curType==='switch'?$('#catalogPoe').value:'',query:$('#modelSearch').value},state);
    const dl=$('#knownDeviceModels');if(dl)dl.innerHTML=allModels.map(m=>`<option value="${esc(m.name)}"></option>`).join('');
    const curVal=$('#model').value;
    const modelLabel=m=>{
      const poeText=m.poe?(m.modelType==='poe-plus'||m.name.includes('PoE+')?' PoE+':' PoE'):curType==='switch'?' '+tr('Առանց PoE'):'';
      const sfpText=m.sfp?` · ${m.sfp} SFP`:'';
      const portText=m.ports!==undefined?`${m.ports}p`:'';
      const details=[portText+poeText,sfpText?sfpText.slice(3):'',m.height?m.height+'U':''].filter(Boolean).join(' · ');
      return details?`${m.name} (${details})`:m.name;
    };
    $('#modelPreset').innerHTML=opts([['',tr(allModels.length?'Սեփական մոդել / ձեռքով':'Մոդելներ չեն գտնվել')],...allModels.map(m=>[m.name,modelLabel(m)])],allModels.some(m=>m.name===curVal)?curVal:'');
    showModelInfo();
  };
  let appliedModel=currentType+'|'+String(defaults.model||'').trim().toLowerCase();
  const applyModelDefaults=()=>{
    const curType=$('#type').value, val=String($('#model')?.value||'').trim();
    const key=curType+'|'+val.toLowerCase();if(key===appliedModel)return;appliedModel=key;
    $('#modelPreset').value=[...$('#modelPreset').options].some(option=>option.value===val)?val:'';
    const defs=D.modelDefaults(curType,val,state);
    if(defs){
      if(defs.ports!==undefined)setPortChoices(defs.ports);
      if(defs.height)$('#height').value=defs.height;
      if(defs.sfpCount!==undefined&&$('#sfpCount'))$('#sfpCount').value=defs.sfpCount;
      if(defs.modelType&&$('#modelType'))$('#modelType').value=defs.modelType;
      $('#modelBrand').value=D.modelBrand(val);$('#catalogPorts').value=String(defs.ports);$('#catalogPoe').value=curType==='switch'?(defs.modelType==='none'?'none':'poe'):'';
      syncTypeFields();
      if(catalog)$('#height').onchange?.();
      updateKnownModels();
    }
    showModelInfo();
  };
  if(catalog){
    const suggestPosition=()=>{const target=findRack($('#targetRack').value)?.r;if(!target)return;const height=Number($('#height').value)||1;$('#pos').max=target.u;$('#height').max=target.u;const freePos=Array.from({length:target.u},(_,i)=>target.u-i).find(pos=>pos+height-1<=target.u&&!target.devices.some(device=>pos<device.pos+device.height&&pos+height>device.pos));if(freePos)$('#pos').value=freePos;else $('#pos').value=1;};
    $('#targetRack').onchange=suggestPosition;$('#height').onchange=suggestPosition;suggestPosition();
  }
  syncTypeFields();
  updateBrands();
  if(defaults.model)$('#modelBrand').value=D.modelBrand(defaults.model);
  updateKnownModels();
  $('#modelSearch').oninput=updateKnownModels;
  const filterCatalog=()=>{updateKnownModels();if($('#model').value&&!$('#modelPreset').value){$('#model').value='';appliedModel='';showModelInfo();}};
  $('#modelBrand').onchange=filterCatalog;
  $('#catalogPorts').onchange=()=>{if($('#catalogPorts').value!=='')setPortChoices(Number($('#catalogPorts').value));filterCatalog();};
  $('#catalogPoe').onchange=()=>{const value=$('#catalogPoe').value;if(value==='none')$('#modelType').value='none';else if(value==='poe'&&!['poe','poe-plus'].includes($('#modelType').value))$('#modelType').value='poe';filterCatalog();};
  if(!d&&!defaults.portList&&defaults.model){appliedModel='';applyModelDefaults();}
  $('#model').oninput=applyModelDefaults;
  $('#model').onchange=applyModelDefaults;
  $('#modelPreset').onchange=()=>{if($('#modelPreset').value){$('#model').value=$('#modelPreset').value;appliedModel='';applyModelDefaults();}else{$('#model').value='';appliedModel='';showModelInfo();$('#model').focus?.();}};
  $('#type').onchange=()=>{appliedModel='';$('#modelSearch').value='';$('#model').value='';$('#modelBrand').value='';$('#catalogPorts').value='';$('#catalogPoe').value='';const newType=$('#type').value;const nameInput=$('#name');if(nameInput&&!d){const isAutoName=!nameInput.value.trim()||['PP','SW','RT','SRV','NVR','UPS','ORG','SHELF','DEV'].some(prefix=>new RegExp('^'+prefix+'-\\d+$','i').test(nameInput.value.trim()));if(isAutoName)nameInput.value=D.nextDeviceName(newType,state);}setPortChoices();syncTypeFields();updateBrands();updateKnownModels();};
}
function deviceDetail(id){const {d,r}=findDevice(id)||{};if(!d)return;const byId=new Map(D.rows(state).map(x=>[x.p.id,x]));const modelType=d.type==='switch'&&d.modelType?` · ${d.modelType==='poe'?'PoE':d.modelType==='poe-plus'?'PoE+':tr('Առանց PoE')}`:'';modal(d.name,`<p class="port-title">${esc(r.name)} · U${d.pos} · ${d.height}U${esc(modelType)}${d.model?` · ${esc(d.model)}`:''}</p>${legend()}${devicePorts(d,byId,true)}`,null,button(tr('Խմբագրել սարքը'),'device',id,'primary'));paintPorts();}

function serviceLegend(){return '<div class="service-legend">'+D.serviceEntries(state).map(([key,x])=>`<span><i style="background:${D.serviceColor(state,key)}"></i>${esc(D.serviceLabel(state,key))}</span>`).join('')+'</div>';}
function paintPorts(){
  const byId=new Map(D.rows(state).map(x=>[x.p.id,x]));
  const selected=new Set(selectedPortIds);if(selectedPortId)selected.add(selectedPortId);
  for(const row of byId.values())if(selected.has(row.p.id)&&row.p.switchPortId)selected.add(row.p.switchPortId);
  document.querySelectorAll('.mini-port,.port-overview [data-action="port"]').forEach(el=>{
    const row=byId.get(el.dataset.id);if(!row)return;
    el.classList.remove('free','used','fault','service-port');
    el.classList.add(row.status);
    el.classList.toggle('port-selected',selected.has(row.p.id));
    if(row.status==='fault'){
      el.style.setProperty('--port-color','var(--fault)');
      el.style.setProperty('--port-ink','#ffffff');
    }else{
      if(row.service)el.classList.add('service-port');
      const color=D.serviceColor(state,row.service);
      el.style.setProperty('--port-color',color);
      const rgb=color.slice(1).match(/../g).map(x=>{const v=parseInt(x,16)/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});
      el.style.setProperty('--port-ink',rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722>.179?'#10242a':'#ffffff');
    }
    el.setAttribute('aria-pressed',String(selected.has(row.p.id)));
    const description=`${row.device} / ${row.port}${el.classList.contains('optical-port')?' SFP':''} · ${row.status==='fault'?D.statusLabel(state,'fault'):D.serviceLabel(state,row.service)} · VLAN ${row.vlan||'—'} · ${D.statusLabel(state,row.status)} · ${row.cable} ${row.room}`;
    el.title=description;el.setAttribute('aria-label',description);
  });
}
function renderPortTools(){
  const host=$('#portTools');if(!host)return;
  if(selectedPortIds.size){
    const services=D.serviceEntries(state);
    const rows=new Map(D.rows(state).map(row=>[row.p.id,row]));
    const chosen=[...selectedPortIds].map(id=>rows.get(id)).filter(Boolean);
    host.innerHTML=`<div class="eyebrow">${tr('ԲԱԶՄԱԿԻ ԸՆՏՐՈՒԹՅՈՒՆ')}</div><h2 aria-live="polite">${chosen.length} ${tr('պորտ')}</h2><ul class="selected-port-list">${chosen.map(row=>`<li><div><strong>${esc(row.device)} / ${row.port}${row.endpointName?' · '+esc(row.endpointName):''}</strong><small>${esc(row.floor)} / ${esc(row.rack)} · ${esc(D.deviceTypes(state).find(([key])=>key===row.type)?.[1]||row.type)}</small><small>${esc(D.serviceLabel(state,row.service))} · VLAN ${esc(row.vlan||'—')}${row.connection?' · '+esc(row.connection):''}</small></div><button type="button" class="button small" data-action="bulk-remove" data-id="${esc(row.p.id)}" aria-label="${esc(tr('Հանել ընտրությունից')+' · '+row.device+' / '+row.port)}">×</button></li>`).join('')}</ul>${select('bulkService',tr('Պորտերի նշանակություն'),[['__keep__',tr('Ընտրել')],...services.map(([key])=>[key,D.serviceLabel(state,key)])],'__keep__')}<div class="bulk-service-actions">${button(tr('Կիրառել ընտրվածներին'),'bulk-apply','','primary')}${button(tr('Չեղարկել ընտրությունը'),'bulk-clear','','small')}</div>`;
    return;
  }
  const item=findPort(selectedPortId);
  if(!item||item.r.id!==route().id){
    host.innerHTML=tr`<div class="eyebrow">ԳՈՐԾԻՔՆԵՐ</div><h2>Պորտի խմբագրում</h2><p class="hint">Սեղմեք ռաքի պորտին։ Տվյալները կխմբագրվեն այստեղ՝ ռաքի կողքին։</p><h3 class="link-heading">Կապի կարգավորումներ · գույներ</h3>${serviceLegend()}<p class="hint">Պորտի հիմնական գույնը ցույց է տալիս նշանակությունը։ Փոքր կետը՝ ազատ, զբաղված կամ անսարք վիճակը։</p>`;
    return;
  }
  const {p,d,r}=item;
  const incoming=D.ports(state).find(x=>x.p.switchPortId===p.id);
  const info=incoming?.p||p;
  const v=portDraft?.id===p.id?portDraft.values:{...info,status:incoming?(p.status==='fault'?'fault':'used'):p.status};
  if(v.status==='fault')v.service='';
  if(!v.vlan&&v.service)v.vlan=serviceVlan(v.service);
  const all=D.ports(state),usedTargets=new Set(all.filter(x=>x.p.id!==p.id&&x.p.switchPortId).map(x=>x.p.switchPortId));
  const canConnect=d.type==='panel'||d.type==='router';
  const choices=all.filter(x=>{
    if(x.p.id===p.id||x.d.id===d.id)return false;
    if(usedTargets.has(x.p.id))return false;
    if(x.p.switchPortId)return false;
    if(d.type==='router')return x.d.type==='switch'||D.isNetworkDevice(x.d);
    return D.isNetworkDevice(x.d);
  }).map(x=>[x.p.id,`${x.f.name} / ${x.r.name} / ${x.d.name} / ${x.p.number}${D.portLayout(x.d).find(y=>y.p.id===x.p.id)?.optical?' SFP':''}${x.p.status==='fault'?tr(' · ԱՆՍԱՐՔ'):''}`]);
  const deviceTypeLabel=D.deviceTypes(state).find(([key])=>key===d.type)?.[1]||(d.type==='panel'?tr('Փաչ պանել'):tr('Սվիչ'));
  host.innerHTML=tr`<div class="port-editor-heading"><div><div class="eyebrow">ԸՆՏՐՎԱԾ ՊՈՐՏ</div><h2>${esc(d.name)} / ${p.number}</h2></div>${button('×','port-deselect','','small')}</div><p class="port-title">${esc(r.name)} · ${esc(deviceTypeLabel)}</p>
  <form id="portForm">
    ${input('endpointName',tr('Միացված սարքի անվանում'),v.endpointName||'','text','maxlength="200" placeholder="WiFi B zone"')}
    <fieldset class="link-config"><legend>Կապի կարգավորումներ</legend>
      <div class="service-choices ${v.status==='fault'?'is-fault':''}">${D.serviceEntries(state).map(([key,x])=>`<label class="service-choice" style="--service-color:${D.serviceColor(state,key)}"><input type="radio" name="service" value="${key}" ${v.status!=='fault'&&(v.service||'')===key?'checked':''} ${v.status==='fault'?'disabled':''}><span><i></i>${esc(D.serviceLabel(state,key))}</span></label>`).join('')}</div>
    </fieldset>
    ${incoming?tr`<div class="connection-path">Կապ՝ ${esc(incoming.d.name)} / ${incoming.p.number}<br><small>Նշանակությունը, VLAN-ն ու մալուխի տվյալները ընդհանուր են կապի երկու ծայրերի համար։</small></div>`:''}
    <div class="form-grid">
      ${select('status',tr('Վիճակ'),incoming?[['used',D.statusLabel(state,'used')],['fault',D.statusLabel(state,'fault')]]:Object.keys(D.statuses).map(key=>[key,D.statusLabel(state,key)]),v.status)}
      ${input('cable',tr('Մալուխի համար'),v.cable,'text','maxlength="200" placeholder="C-024"')}
      ${canConnect?`<div class="field full">${select('switchPortId',tr('Միացված սվիչի պորտ'),[['',tr('Կապ չկա')],...choices],v.switchPortId)}</div>`:''}
    </div>
    <details class="port-extra"><summary>${tr('Այլ տվյալներ')}</summary><div class="form-grid">
      ${select('vlanPreset','VLAN',[['',tr('Չնշված')],...D.networks(state).map(n=>[String(n.vlan),networkLabel(n)]),['__custom__',tr('Այլ VLAN / ձեռքով')]],v.vlan?(D.networks(state).some(n=>String(n.vlan)===String(v.vlan))?String(v.vlan):'__custom__'):'')}
      <div data-custom-vlan ${v.vlan&&!D.networks(state).some(n=>String(n.vlan)===String(v.vlan))?'':'hidden'}>${input('vlan',tr('VLAN ID'),v.vlan||'','number','min="1" max="4094" step="1" placeholder="20"')}</div>
      ${select('floorId',tr('Նպատակակետի հարկ'),[['',tr('Ընտրել')],...state.floors.map(f=>[f.id,f.name])],v.floorId)}
      ${input('room',tr('Սենյակ'),v.room,'text','maxlength="200" placeholder="205"')}
      ${input('door',tr('Դուռ / տեղադրություն'),v.door,'text',tr('maxlength="200" placeholder="Աջ կողմի դուռ"'))}
      ${input('side',tr('Կողմ'),v.side,'text','maxlength="200" list="sides"')}
      <datalist id="sides"><option value="Աջ"><option value="Ձախ"><option value="Կենտրոն"></datalist>
      <div class="field full"><label for="notes">${tr('Լրացուցիչ նշումներ')}</label><textarea id="notes" name="notes" maxlength="2000">${esc(v.notes)}</textarea></div>
    </div></details>
    <div id="portError" class="form-error" role="alert" hidden></div>
    <div class="port-save-status hint" id="portSaveStatus" role="status">Փոփոխությունները պահպանվում են ավտոմատ։</div>
    <div class="form-actions">${button(tr('Չեղարկել'),'port-discard','','small')}${button(tr('Մաքրել'),'port-clear',p.id,'danger')}<button type="submit" class="button primary">Պահպանել</button></div>
  </form>`;
  const form=$('#portForm');
  const syncFaultState=()=>{
    const isFault=form.elements.status?.value==='fault';
    const choices=form.querySelector('.service-choices');
    if(choices){
      choices.classList.toggle('is-fault',isFault);
      choices.querySelectorAll('input[name="service"]').forEach(r=>{
        if(isFault)r.checked=false;
        r.disabled=isFault;
      });
    }
  };
  form.addEventListener('input',stagePortDraft);
  form.addEventListener('change',e=>{
    if(e.target.name==='vlanPreset'){
      const custom=e.target.value==='__custom__';form.querySelector('[data-custom-vlan]').hidden=!custom;
      if(!custom)form.elements.vlan.value=e.target.value;
      else form.elements.vlan.focus();
    }
    if(e.target.name==='status'){
      syncFaultState();
      stagePortDraft();
      paintPorts();
    }
    if(e.target.name==='service'&&!form.elements.vlan.value){
      form.elements.vlan.value=serviceVlan(e.target.value);
      form.elements.vlanPreset.value=form.elements.vlan.value;
    }
    stagePortDraft();
  });
  form.onsubmit=async e=>{e.preventDefault();stagePortDraft();if(flushPortEditor()&&await save())toast(tr('Պորտը պահպանված է'));};
}
function stagePortDraft(){
  const form=$('#portForm');if(!form)return;
  const values=Object.fromEntries(new FormData(form));
  if(values.status==='fault')values.service='';
  portDraft={id:selectedPortId,values};
  portDraftDirty=true;clearTimeout(portTimer);
  if($('#portSaveStatus'))$('#portSaveStatus').textContent=tr('Փոփոխվում է…');
  recovery();
  portTimer=setTimeout(()=>flushPortEditor(),600);
}
function flushPortEditor(){
  clearTimeout(portTimer);
  if(!portDraftDirty||!portDraft)return true;
  const {id,values:v}=portDraft;
  try{
    const form=$('#portForm');if(form&&!form.checkValidity())throw new Error(tr('Ստուգեք դաշտերը։ VLAN-ը պետք է լինի 1–4094 ամբողջ թիվ կամ դատարկ։'));
    commit(s=>{
      const entry=D.ports(s).find(x=>x.p.id===id);if(!entry)throw new Error(tr('Պորտը չի գտնվել'));
      const current=entry.p,source=D.ports(s).find(x=>x.p.switchPortId===id)?.p||current;
      for(const key of ['endpointName','cable','floorId','room','door','side','notes','service','vlan'])source[key]=String(v[key]||'').trim();
      if(source.vlan)source.vlan=String(Number(source.vlan));
      if(source===current){
        current.status=v.status;current.switchPortId=v.switchPortId||'';
        if(current.status==='fault'){
          current.service='';source.service='';
        }else if(current.status==='free'&&(current.cable||current.switchPortId||current.service)){
          current.status='used';
        }
      }else{
        current.status=v.status==='fault'?'fault':'free';
        if(current.status==='fault'){
          current.service='';source.service='';
        }else if(source.status==='free'&&(source.cable||source.service)){
          source.status='used';
        }
      }
    },false);
    portDraftDirty=false;portDraft=null;
    if($('#portError'))$('#portError').hidden=true;
    if($('#portSaveStatus'))$('#portSaveStatus').textContent=tr('Փոփոխությունը պատրաստ է պահպանման։');
    const current=findPort(id);if(current&&$('#portForm [name=status]'))$('#portForm [name=status]').value=D.rows(state).find(x=>x.p.id===id).status;
    paintPorts();return true;
  }catch(e){
    if($('#portError')){$('#portError').hidden=false;$('#portError').textContent=tr(e.message);}
    if($('#portSaveStatus'))$('#portSaveStatus').textContent=tr('Չի պահպանվել։ Ուղղեք սխալը կամ չեղարկեք փոփոխությունը։');
    status(tr('Պորտի փոփոխությունը չի պահպանվել'),true);return false;
  }
}
function portModal(id){
  if(!flushPortEditor())return;
  const original=findPort(id),item=panelPortFor(id);
  if(!original)return;
  if(D.isNetworkDevice(original.d)&&!item){toast(tr('Սվիչի պորտն ընտրելու համար նախ միացրեք այն փաչ պանելի կամ ռաուտերի պորտին։'));return;}
  const targetPort=item||original;
  if(!targetPort?.p){toast(tr('Պորտը չի գտնվել'));return;}
  selectedPortIds.clear();
  selectedPortId=targetPort.p.id;portDraft=null;portDraftDirty=false;panelPrefs.right=true;if(window.matchMedia('(max-width:760px)').matches)panelPrefs.left=false;applyPanels();
  $('#dialog').close();
  if(route().view!=='rack'||route().id!==targetPort.r.id){location.hash='#rack/'+targetPort.r.id;return;}
  renderPortTools();paintPorts();
  if(window.matchMedia('(max-width:760px)').matches)$('#portTools').scrollIntoView?.({behavior:'smooth',block:'start'});
}
function moveDevice(id,direction){
  const found=D.devices(state).find(x=>x.d.id===id);
  if(!found)return;
  const next=D.findNextDevicePosition(found.r,found.d,direction);
  if(next===null){
    toast(direction==='down'?tr('Ներքևում ազատ տեղ չկա'):tr('Վերևում ազատ տեղ չկա'));
    return;
  }
  commit(s=>{const d=D.devices(s).find(x=>x.d.id===id)?.d;if(d)d.pos=next;});
  render();
}
async function uploadPhoto(id,file){if(!file)return;if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error(tr('Ընտրեք PNG, JPEG կամ WebP լուսանկար'));if(file.size>12*1024*1024)throw new Error(tr('Լուսանկարը պետք է լինի մինչև 12 ՄԲ'));
  const uploadCompany=activeCompanyId;
  const bitmap=await createImageBitmap(file);const scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height)),canvas=document.createElement('canvas');canvas.width=Math.round(bitmap.width*scale);canvas.height=Math.round(bitmap.height*scale);const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();const photo=canvas.toDataURL('image/jpeg',.82);if(uploadCompany!==activeCompanyId)throw new Error(tr('Ընկերությունը փոխվել է։ Լուսանկարը նորից ընտրեք համապատասխան ընկերությունում։'));commit(s=>{s.floors.flatMap(f=>f.racks).find(r=>r.id===id).photo=photo;});toast(tr('Լուսանկարը ավելացվել է'));
}
function download(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);}
async function backup(){const data={application:'RackMap',schema:2,exportedAt:new Date().toISOString(),state,portDraft:portDraftDirty?portDraft:null},format=state.backupFormat||'json';const blob=format==='xlsx'?new Blob([await ProjectFile.encode(data,tr)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}):new Blob([JSON.stringify(data,null,2)],{type:'application/json'});download(blob,'MyPatch-'+new Date().toISOString().slice(0,10)+'.'+format);}
function openPdfExportOptions(){
  const baseRows=D.rows(state,{...filters,service:'',services:''});
  const counts=new Map();for(const row of baseRows){const key=row.service||'__none__';counts.set(key,(counts.get(key)||0)+1);}
  const options=[['__none__',tr('Չնշված')],...D.serviceEntries(state).filter(([key])=>key).map(([key])=>[key,D.serviceLabel(state,key)])]
    .filter(([key])=>counts.has(key));
  const list=options.map(([key,label])=>`<label class="pdf-service-option"><input type="checkbox" name="pdfService" value="${esc(key)}"><span>${esc(label)}</span><strong>${counts.get(key)||0}</strong></label>`).join('');
  const body=`<p class="hint">${tr('Ընտրեք՝ արտահանել բոլոր ֆիլտրված տվյալները, թե միայն որոշ նշանակություններ, օրինակ՝ վարդակները։')}</p><fieldset class="pdf-export-scope"><legend>${tr('Արտահանման շրջանակ')}</legend><label><input type="radio" name="pdfScope" value="all" checked> ${tr('Բոլոր ֆիլտրված պորտերը')}</label><label><input type="radio" name="pdfScope" value="services"> ${tr('Միայն ընտրված նշանակությունները')}</label></fieldset><fieldset id="pdfServiceOptions" class="pdf-service-options" disabled><legend>${tr('Ընտրեք նշանակությունները')}</legend>${list||`<p class="hint">${tr('Այս ֆիլտրերով նշանակություններ չեն գտնվել։')}</p>`}</fieldset>${pdfSpecialistOption()}`;
  modal(tr('PDF արտահանման ընտրություն'),body,async fd=>{
    const exportFilters={...filters},showItSpecialist=fd.has('showItSpecialist');
    if(fd.get('pdfScope')==='services'){
      const selected=fd.getAll('pdfService').map(String);
      if(!selected.length)throw new Error(tr('Ընտրեք առնվազն մեկ նշանակություն։'));
      exportFilters.service='';
      exportFilters.services=selected.join(',');
    }else delete exportFilters.services;
    if(personal())return exportPersonal('pdf',exportFilters,{showItSpecialist});
    const exportCompany=activeCompanyId;
    if(!await save())throw new Error(tr('Նախ պահպանեք փոփոխությունները'));
    const res=await fetch(companyUrl(`/api/export.pdf?${new URLSearchParams({...exportFilters,showItSpecialist:showItSpecialist?'1':'0'})}`,exportCompany));
    if(!res.ok)throw new Error((await res.json()).error);
    download(await res.blob(),'RackMap.pdf');toast(tr('Հաշվետվությունը պատրաստ է'));
  });
  const form=$('#modalForm'),scope=form?.querySelectorAll('[name="pdfScope"]'),fieldset=$('#pdfServiceOptions');
  const sync=()=>{if(fieldset)fieldset.disabled=form.querySelector('[name="pdfScope"]:checked')?.value!=='services';};
  scope?.forEach(radio=>radio.addEventListener('change',sync));
  sync();
  const submit=form?.querySelector('button[type="submit"]');if(submit)submit.textContent=tr('Արտահանել PDF');
}
async function exportReport(type){if(type==='pdf')return openPdfExportOptions();if(personal())return exportPersonal(type);const exportCompany=activeCompanyId,exportFilters={...filters};if(!await save())throw new Error(tr('Նախ պահպանեք փոփոխությունները'));const res=await fetch(companyUrl(`/api/export.${type}?${new URLSearchParams(exportFilters)}`,exportCompany));if(!res.ok)throw new Error((await res.json()).error);download(await res.blob(),`RackMap.${type}`);toast(tr('Հաշվետվությունը պատրաստ է'));}
async function readBackupFile(file){if(file.size>24*1024*1024)throw new Error(tr('Ֆայլը չափազանց մեծ է'));let data;try{data=/\.xlsx$/i.test(file.name)?await ProjectFile.decode(file):JSON.parse(await file.text());}catch{throw new Error(tr('Պահուստային ֆայլը վնասված է կամ չի աջակցվում'));}
  if(data.format==='ditaknet-rackmap-cloud'&&data.version===1&&Array.isArray(data.companies)){
    if(!data.companies.length)throw new Error(tr('Պահուստային պատճենում ընկերություններ չկան'));
    for(const row of data.companies)D.validate(row.body);
  }else D.validate(data.state||data);return data;
}
async function restoreFile(file,{personalWorkspace=false}={}){if(!file)return;const data=await readBackupFile(file);
  if(data.companies){modal(tr('Ընտրեք վերականգնվող ընկերությունը'),select('restoreCompany',tr('Ընկերություն'),data.companies.map((row,i)=>[i,row.body.company])),async fd=>{const row=data.companies[Number(fd.get('restoreCompany'))];setTimeout(()=>restoreFile(new File([JSON.stringify({state:row.body})],'company.json'),{personalWorkspace}).catch(e=>toast(e.message)),0);});return;}
  const next=data.state||data;
  const draft=data.portDraft;
  if(draft&&(!draft.values||typeof draft.values!=='object'||!Object.values(draft.values).every(v=>typeof v==='string')||!D.ports(next).some(x=>x.p.id===draft.id)))throw new Error(tr('Պորտի չպահված պատճենի ձևաչափը սխալ է'));
  confirmAction(tr('Վերականգնել պատճենը'),tr`Ընկերություն՝ ${next.company}։ Հարկեր՝ ${next.floors.length}։ Ներկայիս տվյալները կփոխարինվեն և կպահվեն պատմության մեջ։`,async()=>{
    if(personalWorkspace){await beginWorkspace('personal');if(!ready)throw new Error(tr('Չհաջողվեց կատարել գործողությունը'));}
    clearTimeout(portTimer);portDraft=null;portDraftDirty=false;
    commit(s=>{Object.keys(s).forEach(k=>delete s[k]);Object.assign(s,next);});
    if(!await save())throw new Error(tr('Չհաջողվեց կատարել գործողությունը'));
    if(draft){portDraft=draft;portDraftDirty=true;selectedPortId=draft.id;location.hash='#rack/'+findPort(draft.id).r.id;render();}
  });
}
function deleteItem(kind,id){const item=kind==='floor'?state.floors.find(f=>f.id===id):kind==='rack'?findRack(id)?.r:findDevice(id)?.d;if(!item)return;confirmAction(tr`Ջնջել ${item.name}`,kind==='floor'?tr('Կջնջվեն այս հարկի ռաքերը, սարքերը և պորտերը։ Նպատակակետերի հարկի հղումները կմաքրվեն։'):tr('Կջնջվեն նաև ներառված պորտերի տվյալները և դրանց կապերը։ Նախորդ տարբերակը կմնա պահպանման պատմության մեջ։'),()=>{
    commit(s=>{const removed=new Set();
      if(kind==='floor'){const f=s.floors.find(x=>x.id===id);for(const r of f.racks)for(const d of r.devices)for(const p of d.portList)removed.add(p.id);s.floors=s.floors.filter(x=>x.id!==id);for(const {p} of D.ports(s))if(p.floorId===id)p.floorId='';}
      else if(kind==='rack'){for(const f of s.floors){const r=f.racks.find(x=>x.id===id);if(r){for(const d of r.devices)for(const p of d.portList)removed.add(p.id);f.racks=f.racks.filter(x=>x.id!==id);}}}
      else {for(const {r,d} of D.devices(s))if(d.id===id){for(const p of d.portList)removed.add(p.id);r.devices=r.devices.filter(x=>x.id!==id);}}
      D.disconnect(s,removed);
    });if(kind==='rack'||kind==='floor')location.hash='#floors';
  });}
async function reloadShared(){if((dirty||portDraftDirty)&&!confirm(tr('Բեռնե՞լ ընդհանուր տարբերակը։ Ձեր չպահված փոփոխությունները պահեք «Ներբեռնել իմ տվյալները» կոճակով։')))return;const data=await api('/api/state');state=data.state;revision=data.revision;dirty=false;conflict=false;clearTimeout(portTimer);portDraftDirty=false;portDraft=null;$('#connectionBanner').hidden=true;$('#dialog').close();status(tr('Պահված է'));render();}
function renderCompanySelect(){
  const select=$('#companySelect');if(!select)return;
  select.innerHTML=opts(companies.map(c=>[c.id,c.id===activeCompanyId?(state.company||tr('Նոր ընկերություն')):(c.name||tr('Նոր ընկերություն'))]),activeCompanyId);
  select.disabled=companyBusy||!ready;
  const add=$('[data-action="company-new"]');if(add)add.disabled=companyBusy||!ready;
}
async function refreshCompanies(){companies=await api('/api/companies');renderCompanySelect();}
async function deleteCompany(){
  if(!activeCompanyId||!await save())return;
  const id=activeCompanyId,name=state.company,expectedRevision=revision;
  modal(tr('Ջնջել նախագիծը'),`<p><strong>${esc(name)}</strong> · ${state.floors.length} ${tr('Հարկեր')} · ${racks().length} ${tr('Ռաքեր')} · ${D.devices(state).length} ${tr('Սարքեր')}</p><p>${tr('Նախագիծը, դրա տվյալները, պատմությունն ու դիտման հղումները կհեռացվեն։ Մյուս նախագծերը չեն փոխվի։')}</p><p class="hint">${tr('Թիմային նախագիծը կարող է ջնջել միայն ադմինը։')}</p>${input('confirmCompanyName',tr('Հաստատման համար գրեք նախագծի ճշգրիտ անվանումը։'),'','text','required autocomplete="off" maxlength="200"')}`,async fd=>{
    if(fd.get('confirmCompanyName')!==name)throw new Error(tr('Հաստատման համար գրեք նախագծի ճշգրիտ անվանումը։'));
    if(activeCompanyId!==id||revision!==expectedRevision||dirty)throw new Error(tr('Նախագիծը փոխվել է։ Թարմացրեք էջը և կրկին փորձեք։'));
    companyBusy=true;
    try{
      await api('/api/companies',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,revision:expectedRevision})});
      stopLive();clearTimeout(saveTimer);clearTimeout(portTimer);
      try{localStorage.removeItem(recoveryKey());}catch{}
      state=D.empty();revision=0;activeCompanyId='';dirty=false;conflict=false;selectedPortId='';selectedPortIds.clear();portDraft=null;portDraftDirty=false;
      companies=await api('/api/companies');activeCompanyId=companies[0]?.id||'';
      if(activeCompanyId){const result=await api('/api/state');state=result.state;revision=result.revision;}
      try{if(!demoMode){if(activeCompanyId)localStorage.setItem('rackmap-active-company',activeCompanyId);else localStorage.removeItem('rackmap-active-company');}}catch{}
      const url=new URL(location.href);url.searchParams.delete('company');if(activeCompanyId)url.searchParams.set('company',activeCompanyId);url.hash='overview';history.replaceState(null,'',url);render();maintainLive();
    }finally{companyBusy=false;renderCompanySelect();}
  },button(tr('Ներբեռնել պահուստային պատճենը'),'backup'));
  const submit=$('#modalForm button[type=submit]');submit.textContent=tr('Ջնջել նախագիծը');submit.className='button danger';submit.disabled=true;
  $('#confirmCompanyName').oninput=e=>{submit.disabled=e.target.value!==name;};
}
async function switchCompany(id){
  if(companyBusy||id===activeCompanyId){renderCompanySelect();return;}
  companyBusy=true;$('#content').inert=true;renderCompanySelect();
  try{
    if(!await save())throw new Error(tr('Նախ պահպանեք կամ լուծեք ընթացիկ ընկերության չպահված փոփոխությունները։'));
    const data=personal()?await (demoMode?RackDemo:PersonalStore).request(companyUrl('/api/state',id)):await (async()=>{const res=await fetch(companyUrl('/api/state',id),{cache:'no-store'});const data=await res.json();if(!res.ok)throw new Error(tr(data.error));return data;})();
    D.validate(data.state);
    activeCompanyId=id;state=data.state;revision=data.revision;dirty=false;conflict=false;selectedPortId='';portDraft=null;portDraftDirty=false;clearTimeout(portTimer);
    filters={query:'',floor:'',rack:'',type:'',service:'',vlan:'',link:'',status:'',sort:'location'};page=0;
    try{if(!demoMode)localStorage.setItem('rackmap-active-company',id);}catch{}
    const url=new URL(location.href);url.searchParams.set('company',id);url.hash='overview';history.replaceState(null,'',url);
    $('#dialog').close();$('#connectionBanner').hidden=true;status(tr('Պահված է'));render();
    try{if(localStorage.getItem(recoveryKey()))banner(tr('Այս ընկերության համար այս սարքում կա չպահված պատճեն։ Բացեք Կարգավորումները՝ այն վերականգնելու համար։'));}catch{}
  }finally{companyBusy=false;$('#content').inert=false;renderCompanySelect();}
}
function backupFormatField(value='xlsx'){return select('backupFormat',tr('Պահուստային ֆայլի տեսակ'),[['xlsx','Excel (.xlsx)'],['json','JSON (.json)']],value);}
function newCompany(){
  modal(tr('Նոր ընկերություն'),tr`<div class="form-grid">${input('name',tr('Ընկերության անվանում'),'','text','required maxlength="200"')}${input('floorCount',tr('Հարկերի քանակ'),1,'number','required min="1" max="200"')}</div>${select('backupFormat',tr('Պահուստային ֆայլի տեսակ'),[['xlsx','Excel (.xlsx)'],['json','JSON (.json)']],'xlsx')}${styleFields()}<p class="hint">Կստեղծվի առանձին ընկերություն։ Գործող ընկերության ռաքերն ու կապերը կմնան իրենց տեղում։</p>`,async fd=>{
    if(!await save())throw new Error(tr('Նախ պահպանեք գործող ընկերության փոփոխությունները։'));
    const data=await api('/api/companies',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:fd.get('name'),floorCount:Number(fd.get('floorCount')),style:{...readStyle(fd),backupFormat:fd.get('backupFormat')||'xlsx'}})});
    await refreshCompanies();await switchCompany(data.id);
  });
}
async function backupAll(){
  if(personal()){if(!await save())return;download(new Blob([JSON.stringify(await api('/api/backup'))],{type:'application/json'}),'MyPatch-personal-all.json');return;}
  if(!await save())throw new Error(tr('Նախ պահպանեք փոփոխությունները'));
  const res=await fetch(companyUrl('/api/backup'),{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  if(!res.ok)throw new Error((await res.json()).error);
  download(await res.blob(),`RackMap-all-companies-${new Date().toISOString().slice(0,10)}.${cloudMode?'json':'sqlite'}`);toast(tr('Բոլոր ընկերությունների պատճենը պատրաստ է'));
}
async function switchStorage(mode){
  if(demoMode){location.assign('/');return;}
  stopLive();
  onboardingChoice=mode;onboardingVisible=false;
  try{localStorage.setItem('rackmap-workspace-choice',mode);}catch{}
  if(modeBusy)return;if(storageMode===mode){if(!ready)await init();return;}
  if(ready&&!await save())throw new Error(tr('Նախ պահպանեք ընթացիկ փոփոխությունները'));
  modeBusy=true;ready=false;
  try{storageMode=mode;try{localStorage.setItem('rackmap-storage-mode',mode);}catch{}activeCompanyId='default';selectedPortId='';portDraft=null;portDraftDirty=false;dirty=false;conflict=false;filters={query:'',floor:'',rack:'',type:'',service:'',vlan:'',link:'',status:'',sort:'location'};page=0;clearTimeout(portTimer);clearTimeout(saveTimer);
    const url=new URL(location.href);url.searchParams.delete('company');url.hash='settings';history.replaceState(null,'',url);
    accountReadOnly=false;accountUserId='';await init();
  }finally{modeBusy=false;}
}
async function connectCloud(){
  await AppReset.ensureSessionCleared();
  if(!await save())return;
  const res=await fetch('/api/config');if(!res.ok)throw new Error(tr('Cloud կապ չկա'));
  const config=await res.json();
  if(!config.pinEnabled&&config.accountEnabled){await switchStorage('shared');return;}
  if(!config.pinEnabled)throw new Error(tr('Թիմային կոդը դեռ միացված չէ։ Ադմինիստրատորը պետք է կարգավորի cloud PIN-ը։'));
  modal(tr('Միանալ թիմային cloud-ին'),tr('<p>Կոդով մուտքից հետո կբացվի թիմի ընդհանուր բազան։ Անձնական ընկերությունները կմնան այս սարքում։</p>')+input('cloudPin',tr('Թիմային PIN'),'','password','required inputmode="numeric" pattern="[0-9]{8,12}" autocomplete="off"'),async fd=>{
    await AppReset.ensureSessionCleared();
    const response=await fetch('/api/auth/pin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pin:fd.get('cloudPin'),client:liveSessionId})});const result=await response.json();if(!response.ok)throw new Error(result.error);
    await switchStorage('shared');
  });
}
async function exportPersonal(type,exportFilters=filters,{showItSpecialist=false}={}){
  if(!await save())return;
  if(type==='pdf'){
    if(!window.PDFDocument)await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/pdfkit.js';script.onload=resolve;script.onerror=()=>reject(new Error(tr('Չհաջողվեց կատարել գործողությունը')));document.head.append(script);});
    const response=await fetch('/assets/DejaVuSans.ttf');if(!response.ok)throw new Error(tr('Չհաջողվեց կատարել գործողությունը'));
    const chunks=await RackHandover.createPortReport(PDFDocument,state,{font:new Uint8Array(await response.arrayBuffer()),filters:exportFilters,tr,language:globalThis.RackI18n?.language||'hy',showItSpecialist});
    download(new Blob(chunks,{type:'application/pdf'}),'MyPatch-personal.pdf');toast(tr('Հաշվետվությունը պատրաստ է'));return;
  }
  if(!window.ExcelJS)await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/exceljs.min.js';script.onload=resolve;script.onerror=()=>reject(new Error(tr('Excel գործիքը չբեռնվեց։ Միացեք ցանցին և կրկին փորձեք։')));document.head.append(script);});
  const book=new ExcelJS.Workbook(),sheet=book.addWorksheet(tr('Միացումներ'));const fields=['floor','rack','device','port','switchName','switchPort','status','cable','destination','room','door','side','connection','service','vlan','notes'];
  sheet.addRow([tr('Հարկ'),tr('Ռաք'),tr('Սարք'),tr('Պորտ'),tr('Սվիչ'),tr('Սվիչի պորտ'),tr('Վիճակ'),tr('Մալուխ'),tr('Հարկ՝ նպատակակետ'),tr('Սենյակ'),tr('Դուռ'),tr('Կողմ'),tr('Կապ'),tr('Նշանակություն'),'VLAN',tr('Նշումներ')]);
  for(const row of D.rows(state,filters))sheet.addRow(fields.map(k=>k==='status'?D.statusLabel(state,row[k]):k==='service'?D.serviceLabel(state,row[k]):row[k]));
  sheet.columns.forEach(c=>c.width=22);download(new Blob([await book.xlsx.writeBuffer()]),'MyPatch-personal.xlsx');
}
function openConnectionPdfOptions(rackId){
  modal(tr('PDF արտահանման ընտրություն'),pdfSpecialistOption(),fd=>exportConnections('pdf',rackId,{showItSpecialist:fd.has('showItSpecialist')}));
  const submit=$('#modalForm')?.querySelector('button[type="submit"]');if(submit)submit.textContent=tr('Արտահանել PDF');
}
async function exportConnections(type,rackId,{showItSpecialist=false}={}){
  const found=findRack(rackId);if(!found)return;
  const report=RackConnections.inspect(state,rackId);
  const label=x=>x?`${x.f.name} / ${x.r.name} / ${x.d.name} / ${x.p.number}`:tr('Պորտը չի գտնվել');
  const issueNames={unlinked:tr('Չկապված'),duplicate:tr('Կրկնված'),wrong:tr('Սխալ կապ')};
  const rows=report.records.map(item=>[
    label(item.from),item.to?label(item.to):item.from.p.switchPortId?tr('Պորտը չի գտնվել'):'—',
    item.issues.map(code=>issueNames[code]).join(', ')||tr('Կապված'),
    item.from.p.cable||'',D.serviceLabel(state,item.from.p.service),item.from.p.vlan||'',item.from.p.notes||''
  ]);
  const name=`MyPatch-connections-${String(found.r.name).replace(/[^\p{L}\p{N}-]+/gu,'-').slice(0,48)}.${type}`;
  if(type==='xlsx'){
    if(!window.ExcelJS)await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/exceljs.min.js';script.onload=resolve;script.onerror=()=>reject(new Error(tr('Excel գործիքը չբեռնվեց։ Միացեք ցանցին և կրկին փորձեք։')));document.head.append(script);});
    const book=new ExcelJS.Workbook(),sheet=book.addWorksheet(tr('Կապերի քարտեզ'));
    sheet.addRow([state.company,found.f.name,found.r.name]);sheet.addRow([tr('Կապված'),report.summary.linked,tr('Չկապված'),report.summary.unlinked,tr('Կրկնված'),report.summary.duplicate,tr('Սխալ կապ'),report.summary.wrong]);
    sheet.addRow([]);sheet.addRow([tr('Սկզբնակետ'),tr('Վերջնակետ'),tr('Ստուգման արդյունք'),tr('Մալուխ'),tr('Նշանակություն'),'VLAN',tr('Նշումներ')]);
    for(const row of rows)sheet.addRow(row);
    sheet.getRow(4).font={bold:true,color:{argb:'FFFFFFFF'}};sheet.getRow(4).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF176E68'}};
    sheet.columns.forEach((column,i)=>{column.width=[42,42,24,24,26,12,38][i];});sheet.autoFilter={from:'A4',to:`G${Math.max(4,rows.length+4)}`};sheet.views=[{state:'frozen',ySplit:4}];
    download(new Blob([await book.xlsx.writeBuffer()],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),name);
  }else{
    if(!window.PDFDocument)await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/pdfkit.js';script.onload=resolve;script.onerror=()=>reject(new Error(tr('Չհաջողվեց կատարել գործողությունը')));document.head.append(script);});
    const response=await fetch('/assets/DejaVuSans.ttf');if(!response.ok)throw new Error(tr('Չհաջողվեց կատարել գործողությունը'));
    const chunks=await RackHandover.createConnectionReport(PDFDocument,state,{font:new Uint8Array(await response.arrayBuffer()),tr,report,showItSpecialist});
    download(new Blob(chunks,{type:'application/pdf'}),name);
  }
  toast(tr('Հաշվետվությունը պատրաստ է'));
}
const actions={
  'mobile-menu-toggle':el=>{const open=document.body.classList.toggle('mobile-nav-open');el.setAttribute('aria-expanded',String(open));el.setAttribute('aria-label',open?tr('Փակել արագ մենյուն'):tr('Բացել արագ մենյուն'));},
  'welcome-personal':()=>beginWorkspace('personal'),
  'welcome-shared':()=>beginWorkspace('shared'),
  'welcome-home':()=>{welcomeStep='home';renderWelcome();},
  'welcome-file':()=>$('#welcomeImport').click(),
  'account-signup':()=>renderAccountLogin('signup'),
  'account-login':()=>renderAccountLogin('login'),
  'account-recover':recoverAccountDialog,
  'settings-tab':id=>{if(!['project','users','data','reports','app','releases','audit'].includes(id))return;settingsPage=id;const target='settings/'+id;if(location.hash.slice(1)===target)renderSettings();else location.hash=target;},
  'release-modal':id=>showReleaseModal(id),
  'pin-user-new':()=>pinUserDialog(),
  'pin-user-edit':id=>pinUserDialog(id),
  'pin-users-retry':loadPinUsers,
  'pin-admin-login':async()=>{if(personal()||accountMode()||!pinEnabled)return;if(ready&&!await save())return;renderLogin('pin');},
  'site-recover':recoverFromSiteDialog,
  'site-recover-pin':recoverAccountDialog,
  'site-recover-login':()=>renderAccountLogin('login'),
  'account-pin-new':()=>confirmAction(tr('Փոխարինել անձնական PIN-ը'),tr('Հին անձնական PIN-ը կդադարի աշխատել։ Նոր կոդը պետք է նորից պահպանել։'),async()=>{const result=await api('/api/account/pin/new',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});setTimeout(()=>showPersonalPin(result.pin),0);}),
  'workspace-choice':logoutWorkspace,
  'connect-cloud':connectCloud,
  'personal-mode':async()=>{await switchStorage('personal');navigator.storage?.persist?.().catch(()=>{});},
  'login-pin':()=>renderLogin('pin'),'login-account':()=>renderLogin('account'),
  'toggle-password':(id,el)=>{
    const wrap=el.closest('.password-input-wrap,.secret-wrap');
    const inp=wrap?.querySelector('input');
    if(!inp)return;
    const isPw=inp.type==='password';
    inp.type=isPw?'text':'password';
    el.setAttribute('aria-pressed',String(isPw));
    el.innerHTML=isPw?'<svg viewBox="0 0 24 24" class="eye-icon" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>':'<svg viewBox="0 0 24 24" class="eye-icon" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  },
  'toggle-secret':(id,el)=>{const inp=el.closest('.secret-wrap')?.querySelector('input');if(!inp)return;const isPw=inp.type==='password';inp.type=isPw?'text':'password';el.textContent=isPw?tr('Թաքցնել'):tr('Ցույց տալ');},
  'ui-zoom-out':()=>changeUiZoom(-1),'ui-zoom-in':()=>changeUiZoom(1),
  'panels-close':()=>{panelPrefs.left=false;panelPrefs.right=false;applyPanels();},
  logout:logoutWorkspace,
  'live-users-modal':()=>renderLiveUsersModal(),
  'toggle-left':()=>togglePanel('left'),
  'toggle-right':()=>togglePanel('right'),
  'style-service-add':(id,el)=>{
    const rows=el.closest('.project-style').querySelector('[data-service-style-rows]');
    if(rows.querySelectorAll('[data-service-style^="custom-"]').length>=100){toast(tr('Առավելագույնը 100 նոր ցանցի տեսակ'));return;}
    const key='custom-'+uid();
    rows.insertAdjacentHTML('beforeend',serviceStyleRow({serviceTypes:[{id:key,name:'',color:'#397c78'}]},key,''));
    rows.lastElementChild.querySelector('input[type=text]').focus();
  },
  'style-service-remove':(id,el)=>el.closest('[data-service-style]').remove(),
  'team-login':async()=>{if(ready&&!await save())return;onboardingChoice='shared';storageMode='shared';onboardingVisible=false;rememberWorkspace();init();},
  'app-reset':resetAppDialog,
  'project-style':()=>modal(tr('SVG պատկերակներ և նախագծի անվանումներ ու գույներ'),styleFields(state,true),fd=>commit(s=>D.applyProjectStyle(s,readStyle(fd)))),
  'device-types':deviceTypesModal,
  'model-catalog':modelCatalogModal,
  'device-model-new':id=>deviceModelModal(id),
  'selective-pdf':()=>openSelectivePdfModal('devices'),
  'project-import':importCloudProject,
  'backup-snapshots':backupSnapshotsModal,
  'backup-preview':id=>backupPreviewModal(id),
  'backup-restore-confirm':id=>backupRestoreExecute(id),
  'network-tab':id=>{networkActiveTab=id;renderNetworks();},
  'rack-new-any':()=>{if(!state.floors.length)floorModal();else rackModal('',state.floors[0].id);},
  'catalog-device-new':(type,el)=>deviceModal('', '', undefined,{type,model:el?.dataset.model||''}),
  'catalog-device-copy':id=>{const device=findDevice(id)?.d;if(device)deviceModal('', '', undefined,device);},
  'device-type-delete':id=>confirmAction(tr('Ջնջել սարքի տեսակը'),tr('Այս տեսակը կհեռացվի ընտրացանկից։ Գոյություն ունեցող սարքերը կմնան տվյալներով։'),()=>commit(s=>{s.deviceTypes=(s.deviceTypes||[]).filter(x=>x.id!==id);})),
  'network-new':()=>networkModal(),
  network:networkModal,
  'network-ip-add':()=>{const box=$('#networkIpFields');if(!box)return;const i=box.querySelectorAll('input[name="ip"]').length;box.insertAdjacentHTML('beforeend',`<div class="network-ip-row"><div class="field"><label for="network-ip-${i}">${tr('Ցանցի IP կամ CIDR')} ${i+1}</label><input id="network-ip-${i}" name="ip" type="text" maxlength="200" placeholder="192.168.10.0/24" inputmode="decimal"></div>${button('−','network-ip-remove',String(i),'small danger')}</div>`);},
  'network-ip-remove':index=>{const fields=[...document.querySelectorAll('#networkIpFields .network-ip-row')];if(fields.length>1)fields[Number(index)]?.remove();},
  'network-delete':id=>confirmAction(tr('Ջնջել VLAN ցանցը'),tr('Ցանցը և դրա սարքերի IP գրառումները կհեռացվեն։ Պորտերի VLAN ID-ները չեն փոխվի։'),()=>commit(s=>{s.networks=ensureNetworks(s).filter(x=>x.id!==id);})),
  'host-new':id=>hostModal(id),
  host:hostModal,
  'host-delete':value=>{const [networkId,hostId]=String(value).split('/');confirmAction(tr('Ջնջել սարքի IP-ն'),tr('Այս սարքի IP գրառումը կհեռացվի VLAN ցանցից։'),()=>commit(s=>{const network=ensureNetworks(s).find(x=>x.id===networkId);if(network)network.hosts=network.hosts.filter(x=>x.id!==hostId);}))},
  'scene-left':()=>sceneController?.rotate(-.2),'scene-right':()=>sceneController?.rotate(.2),
  'scene-up':()=>sceneController?.tilt(-.12),'scene-down':()=>sceneController?.tilt(.12),
  'scene-in':()=>sceneController?.zoom(1.2),'scene-out':()=>sceneController?.zoom(1/1.2),
  'scene-front':()=>sceneController?.front(),
  'scene-animation':()=>sceneController?.toggleAnimation(),
  'scene-reset':()=>{sceneController?.reset();document.querySelectorAll('.scene-link').forEach(el=>el.classList.remove('selected'));},
  'scene-select':id=>{sceneController?.select(id);document.querySelectorAll('.scene-link').forEach(el=>el.classList.toggle('selected',el.dataset.link===id));},
  'connections-pdf':id=>openConnectionPdfOptions(id),
  'connections-xlsx':id=>exportConnections('xlsx',id),
  'company-new':newCompany,'company-delete':deleteCompany,'help-open':()=>{modal(tr('Օգնություն'),RackHelp.html(tr,esc));RackHelp.bind($('#dialog'));},'demo-info':()=>modal(tr('Դեմո ռեժիմ'),`<p>${tr('Դեմոյի փոփոխությունները պահվում են միայն այդ ներդիրի հիշողության մեջ։ Էջը թարմացնելիս օրինակը վերականգնվում է։ Ձեր իրական նախագծերն ու մուտքը չեն փոխվում։')}</p>`,null,button(tr('Սկսել դեմոն նորից'),'demo-reset')+'<a class="button primary" href="/">'+tr('Դուրս գալ դեմոյից')+'</a>'),'demo-reset':()=>location.reload(),'backup-all':backupAll,
  save:async()=>{if(await save())toast(tr('Տվյալները պահպանված են'));},close:()=>$('#dialog').close(),
  'toggle-auto-save':async()=>{autoSaveEnabled=!autoSaveEnabled;try{localStorage.setItem('rackmap-auto-save',String(autoSaveEnabled));}catch{}if(!autoSaveEnabled){clearTimeout(saveTimer);status(tr('Ավտոմատ պահպանումն անջատված է'));}else if(dirty){await save();}render();},
  floor:id=>floorModal(id),'rack-new':id=>rackModal('',id),rack:id=>rackModal(id),
  'rack-link-modal':id=>{const f=state.floors.find(x=>x.id===id);if(!f)return;const available=racks().filter(x=>x.f.id!==f.id&&!(f.linkedRackIds||[]).includes(x.r.id));if(!available.length){toast(tr('Կցելու համար այլ ռաք չկա'));return;}modal(tr('Կցել առկա ռաք հարկին'),`<div class="form-grid"><div class="field full">${select('rackId',tr('Ընտրեք առկա ռաքը'),available.map(({r,f:fl})=>[r.id,`${fl.name} / ${r.name} (${r.u}U)`]))}</div></div><p class="hint" style="margin-top:12px">${esc(tr('Ընտրված ռաքը կկցվի այս հարկին որպես սպասարկող ռաք։ Կարող եք օգտագործել դրա պորտերն ու սարքերը այս հարկի հատակագծում։'))}</p>`,fd=>commit(s=>{const target=s.floors.find(x=>x.id===id);const rid=String(fd.get('rackId'));if(target&&rid){target.linkedRackIds=target.linkedRackIds||[];if(!target.linkedRackIds.includes(rid)){target.linkedRackIds.push(rid);toast(tr('Ռաքը հաջողությամբ կցվեց հարկին'));}}}));},
  'rack-unlink':idPair=>{const [floorId,rackId]=idPair.split(':');confirmAction(tr('Անջատե՞լ ռաքը'),tr('Ռաքը կանջատվի այս հարկից։ Ֆիզիկական ռաքն ու սարքերը կմնան իրենց հիմնական հարկում։'),()=>commit(s=>{const target=s.floors.find(x=>x.id===floorId);if(target&&target.linkedRackIds){target.linkedRackIds=target.linkedRackIds.filter(x=>x!==rackId);toast(tr('Ռաքն անջատվեց հարկից'));}}));},
  'device-new':(id,el)=>deviceModal('',id,+el.dataset.pos||undefined),device:id=>deviceModal(id),'device-detail':deviceDetail,'device-move-up':id=>moveDevice(id,'up'),'device-move-down':id=>moveDevice(id,'down'),port:portModal,
  'bulk-service':service=>{
    const ids=[...selectedPortIds];
    commit(s=>{
      for(const id of ids){
        const item=D.ports(s).find(x=>x.p.id===id);
        if(!item||!['panel','router'].includes(item.d.type))continue;
        item.p.service=service;
        if(serviceVlan(service))item.p.vlan=serviceVlan(service);
        if(item.p.status==='free')item.p.status='used';
      }
    });
    selectedPortIds.clear();selectedPortId='';render();
  },
  'bulk-apply':()=>{const service=$('#bulkService')?.value;if(service===undefined||service==='__keep__')return toast(tr('Ընտրեք պորտերի նշանակությունը'));actions['bulk-service'](service);},
  'bulk-remove':id=>{selectedPortIds.delete(id);renderPortTools();paintPorts();},
  'bulk-clear':()=>{selectedPortIds.clear();renderPortTools();paintPorts();},
  'floor-delete':id=>deleteItem('floor',id),'rack-delete':id=>deleteItem('rack',id),'device-delete':id=>deleteItem('device',id),
  'port-deselect':()=>{if(!flushPortEditor())return;selectedPortId='';portDraft=null;renderPortTools();paintPorts();},
  'port-discard':()=>{clearTimeout(portTimer);portDraftDirty=false;portDraft=null;renderPortTools();status(dirty?tr('Չպահված փոփոխություններ'):tr('Պահված է'));},
  'port-clear':id=>{
    const host=$('#portError');if(!host)return;
    host.hidden=false;host.innerHTML=tr('Մաքրե՞լ պորտի տվյալները և կապը։ ')+button(tr('Այո, մաքրել'),'port-clear-confirm',id,'danger small')+button(tr('Չեղարկել'),'port-clear-cancel','','small');
  },
  'port-clear-cancel':()=>{$('#portError').hidden=true;},
  'port-clear-confirm':id=>{
    clearTimeout(portTimer);portDraft=null;portDraftDirty=false;
    commit(s=>{
      const current=D.ports(s).find(x=>x.p.id===id)?.p;
      if(!current)return;
      const incoming=D.ports(s).find(x=>x.p.switchPortId===id)?.p;
      if(incoming){incoming.switchPortId='';incoming.service='';}
      if(current.switchPortId){
        const peer=D.ports(s).find(x=>x.p.id===current.switchPortId)?.p;
        if(peer)peer.service='';
      }
      Object.assign(current,D.port(current.number,current.id));
    });
  },
  company:()=>modal(tr('Ընկերություն'),input('name',tr('Ընկերության անվանում'),state.company,'text','required maxlength="200"')+backupFormatField(state.backupFormat||'json'),fd=>commit(s=>{s.backupFormat=fd.get('backupFormat');s.company=fd.get('name').trim();if(!s.company)throw new Error(tr('Անվանումը պարտադիր է'));})),
  'bulk-floors':()=>modal(tr('Ավելացնել հարկեր'),input('count',tr('Քանի նոր հարկ ավելացնել'),1,'number',`required min="1" max="${200-state.floors.length}"`),fd=>commit(s=>{let n=s.floors.length+1;for(let i=0;i<+fd.get('count');i++){while(s.floors.some(f=>f.name===tr`${n}-րդ հարկ`))n++;s.floors.push({id:uid(),name:tr`${n++}-րդ հարկ`,racks:[]});}})),
  'photo-upload':id=>{const input=$('#photoInput');input.onchange=()=>uploadPhoto(id,input.files[0]).catch(e=>toast(e.message));input.click();},
  photo:id=>modal(tr('Ռաքի լուսանկար'),tr`<img class="photo-full" src="${esc(findRack(id).r.photo)}" alt="Ռաքի լուսանկար">`),
  'photo-remove':id=>confirmAction(tr('Հեռացնել լուսանկարը'),tr('Լուսանկարը կհեռացվի այս ռաքից։'),()=>commit(s=>s.floors.flatMap(f=>f.racks).find(r=>r.id===id).photo='')),
  backup,restore:()=>{const input=$('#restoreInput');input.value='';input.onchange=()=>restoreFile(input.files[0]).catch(e=>toast(e.message));input.click();},
  recovery:()=>{const raw=localStorage.getItem(recoveryKey());if(raw)return restoreFile(new File([raw],'recovery.json',{type:'application/json'}));},
  xlsx:()=>exportReport('xlsx'),pdf:()=>exportReport('pdf'),reload:reloadShared,
  next:()=>{page++;renderResults();},prev:()=>{page--;renderResults();},
  'search-clear':()=>updateSearchFilter('all',''),
  'search-status':id=>{filters.status=(filters.status===id)?'':id;page=0;renderResults();},
  'search-remove':id=>updateSearchFilter(id,''),
  history:async()=>{const rows=await api('/api/history');modal(tr('Պահպանման պատմություն'),rows.length?rows.map(x=>tr`<div class="history-row"><span>Տարբերակ ${x.revision}<br><small>${esc(new Date(x.saved_at).toLocaleString(globalThis.RackI18n?.locale||'hy-AM'))}</small></span>${button(tr('Վերականգնել'),'history-restore',x.revision,'small')}</div>`).join(''):tr('<p class="hint">Պահպանված տարբերակներ դեռ չկան։</p>'));},
  'history-restore':async id=>{const {state:old}=await api('/api/history/'+id);D.validate(old);confirmAction(tr('Վերականգնել նախորդ տարբերակը'),tr`Տարբերակ ${id}։ Ներկայիս տվյալներն ավտոմատ կպահվեն պատմության մեջ։`,()=>commit(s=>{Object.keys(s).forEach(k=>delete s[k]);Object.assign(s,old);}));}
};
document.addEventListener('click',e=>{
  if(resetInProgress){if(e.target.closest('#modalForm button[type=submit]'))return;e.preventDefault();return;}
  const drawingEntry=e.target.closest('[data-drawing-entry]');
  if(drawingEntry&&new URL(drawingEntry.href).origin===RackEditorHandoff.editorOrigin&&location.origin===RackEditorHandoff.mainOrigin){
    e.preventDefault();
    if(!ready||!activeCompanyId||!state.company){toast(tr('Նախ բացեք նախագիծը «Իմ Փաչ»-ում։'));return;}
    if(portDraftDirty&&!flushPortEditor())return;
    void RackEditorHandoff.open(window,{state,readOnly:accountReadOnly}).catch(error=>toast(error.message));return;
  }
  const port=e.target.closest('.mini-port,.port-overview [data-action="port"]');
  if(port&&(e.ctrlKey||e.metaKey)){
    e.preventDefault();
    if(!flushPortEditor())return;
    const item=panelPortFor(port.dataset.id);
    if(item){
      if(selectedPortId)selectedPortIds.add(selectedPortId);
      if(selectedPortIds.has(item.p.id))selectedPortIds.delete(item.p.id);else selectedPortIds.add(item.p.id);
      selectedPortId='';panelPrefs.right=true;if(window.matchMedia('(max-width:760px)').matches)panelPrefs.left=false;applyPanels();renderPortTools();paintPorts();
    }else if(findPort(port.dataset.id)?.d.type==='switch'){
      toast(tr('Չմիացված սվիչի պորտը բազմակի ընտրության համար հասանելի չէ։ Նախ կապեք փաչ պանելի կամ ռաուտերի պորտին։'));
    }
    return;
  }
  const navigation=e.target.closest('a[href^="#"]');
  if(navigation&&window.matchMedia('(max-width:760px)').matches){panelPrefs.left=false;panelPrefs.right=false;document.body.classList.remove('mobile-nav-open');$('.mobile-nav-handle')?.setAttribute('aria-expanded','false');applyPanels();}
  const control=e.target.closest('[data-action]');
  if(portDraftDirty&&((navigation)||control&&!['app-reset','panels-close','login-pin','login-account','toggle-left','toggle-right','backup','reload','port-discard','port-clear-confirm','port-clear-cancel'].includes(control.dataset.action))){
    if(!flushPortEditor()){e.preventDefault();return;}
  }
  const el=e.target.closest('[data-action]');if(!el||el.disabled)return;if(demoMode&&['workspace-choice','account-login','account-signup','site-recover','site-recover-pin','site-recover-login'].includes(el.dataset.action)){location.assign('/');return;}const fn=actions[el.dataset.action];if(fn)Promise.resolve().then(()=>fn(el.dataset.id,el)).catch(err=>toast(err.message));});
document.addEventListener('input',e=>{if(e.target.dataset.filter==='query'){filters.query=e.target.value;page=0;renderResults();}});
document.addEventListener('search',e=>{if(e.target.dataset.filter==='query'){filters.query=e.target.value;page=0;renderResults();}});
document.addEventListener('change',e=>{
  if(e.target.dataset.searchSort!==undefined||e.target.id==='searchSort'){filters.sort=e.target.value;page=0;renderResults();return;}
  if(e.target.dataset.searchSize!==undefined||e.target.id==='searchPageSize'){searchPageSize=Number(e.target.value)||50;page=0;renderResults();return;}
  if(e.target.name==='name'&&e.target.closest('#modalForm'))rememberNetworkType(e.target.value);
  if(e.target.id==='companySelect'){switchCompany(e.target.value).catch(err=>{toast(err.message);renderCompanySelect();});return;}
  const k=e.target.dataset.filter;
  if(k&&k!=='query'){
    filters[k]=e.target.value;
    if(k==='floor'){
      filters.rack='';
      const rs=$('[data-filter=rack]');
      if(rs)rs.innerHTML=opts([['',tr('Բոլոր ռաքերը')],...racks().filter(x=>!filters.floor||x.f.id===filters.floor).map(x=>[x.r.id,`${x.f.name} / ${x.r.name}`])],'');
    }
    page=0;renderResults();
  }
});
window.addEventListener('hashchange',()=>{if(ready){$('#dialog').close();render();$('#content').scrollTop=0;window.scrollTo(0,0);}});
window.addEventListener('beforeunload',e=>{if(resetInProgress)return;if(dirty||saving||portDraftDirty){recovery();e.preventDefault();e.returnValue='';}});
window.matchMedia('(max-width:760px)').addEventListener('change',()=>{if(!ready)return;if(route().view==='rack')render();else applyPanels();});
window.matchMedia('(max-width:1150px)').addEventListener('change',()=>{if(ready&&route().view==='rack')render();});
async function init(){
  if(editorWorkspace){location.replace('/editor.html'+location.search+location.hash);return;}
  updateDrawingEntry();
  if(location.protocol==='file:'){
    location.replace('https://phachpanel.smarttechllc.am/');
    return;
  }
  try{
    if(!onboardingChoice)await restoreRememberedWorkspace();
    if(!onboardingChoice){renderWelcome();return;}
    if(!demoMode)await AppReset.ensureSessionCleared().catch(()=>{});
    onboardingVisible=false;
    let config;
    if(personal()){config={cloud:demoMode?false:!localHost,authRequired:false};}
    else{
      const response=await fetch('/api/config',{signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw new Error(tr('Թիմային սերվերն այս պահին չի պատասխանում։'));
      config=await response.json();remoteConfig=config;
    }
    cloudMode=config.cloud;authRequired=!personal()&&(config.authRequired??cloudMode);pinEnabled=config.pinEnabled;accountEnabled=config.accountEnabled??cloudMode;
    if(!personal()&&config.setupRequired)throw new Error(tr('Սերվերում բացակայում են՝ ')+config.missing.join(', '));
    maxStateBytes=personal()?24*1024*1024:config.maxStateBytes||maxStateBytes;
    $('[data-action=logout]')?.remove();
    $('.save-tools').insertAdjacentHTML('beforeend',button(tr('Դուրս գալ'),'logout','','small'));
    if(accountMode()){const {user}=await api('/api/auth/session');accountUserId=user.id;accountReadOnly=false;}
    companies=await api('/api/companies');
    if(!companies.some(c=>c.id===activeCompanyId))activeCompanyId=companies[0]?.id||'';
    if(!activeCompanyId){state=D.empty();revision=0;ready=true;render();return;}
    const data=await api('/api/state');D.validate(data.state);state=data.state;revision=data.revision;ready=true;status(tr('Պահված է'));render();maintainLive();try{if(localStorage.getItem(recoveryKey()))banner(tr('Այս սարքում կա չպահված պատճեն։ Այն կարող եք վերականգնել Կարգավորումներ բաժնից։'));}catch{}}catch(e){if(e.code===401&&authRequired){renderLogin();return;}
      if(e.code==='AUTH_UNAVAILABLE'){ready=false;document.body.classList.remove('rack-view','login-view');$('#content').innerHTML=`<section class="panel setup"><h1>${tr('Մուտքի ստուգումը ժամանակավորապես անհասանելի է։ Կրկին փորձեք։')}</h1><div class="actions">${button(tr('Կրկին փորձել'),'retry','','primary')}</div></section>`;return;}
      ready=false;document.body.classList.remove('rack-view','login-view');status(personal()?tr('Սարքի պահպանումն անհասանելի է'):tr('Թիմային կապն ընդհատված է'),true);
      $('#content').innerHTML=tr`<section class="panel setup"><div class="eyebrow">ԻՄ ՓԱՉ · ՊԱՀՊԱՆՈՒՄ</div><h1>${personal()?tr('Այս բրաուզերում պահպանումը չբացվեց'):tr('Թիմային բազան այս պահին անհասանելի է')}</h1><p>${personal()?tr('Ստուգեք բրաուզերի պահպանման թույլտվությունը և ազատ տեղը։ Գործող տվյալները չեն ջնջվել։'):tr('Կարող եք կրկին փորձել կամ աշխատել այս սարքի անձնական բազայով։ Թիմի տվյալները մնում են cloud-ում։')}</p><div class="actions"><button class="button primary" data-action="retry">Կրկին փորձել</button>${personal()?'':tr('<button class="button" data-action="personal-mode">Բացել անձնական բազան</button>')}</div><details style="margin-top:20px"><summary>Ստուգման մանրամասներ</summary><p>${esc(tr(e.message))}</p></details></section>`;
    }

}
const languageToggle=$('#languageToggle');
if(languageToggle&&globalThis.RackI18n)languageToggle.addEventListener('click',async()=>{
  const previous=RackI18n.language,languages=RackI18n.languages,next=languages[(languages.indexOf(previous)+1)%languages.length];
  languageToggle.disabled=true;
  try{
    if(modeBusy||companyBusy)return;
    if(ready&&(dirty||portDraftDirty||saving)&&!await save())return;
    // Preserve in-progress setup/sign-in fields without storing credentials.
    const form=$('#setupForm')||$('#loginForm');
    const values=form?[...form.elements].filter(x=>x.name).map(x=>({name:x.name,value:x.value})):[];
    const login=!!$('#loginForm'),personalLogin=$('#loginForm')?.dataset.account==='true',method=$('#pin')?'pin':'account';
    RackI18n.setLanguage(next);
    if(onboardingVisible)renderWelcome();else if(personalLogin)renderAccountLogin(accountMethod);else if(login)renderLogin(method);else if(ready)render();else await init();
    const current=$('#setupForm')||$('#loginForm');
    for(const field of values){const control=current?.elements.namedItem(field.name);if(control)control.value=field.value;}
    if(ready)status(tr(personal()?'Պահված է սարքում':'Պահված է'));
    const logout=$('[data-action=logout]');if(logout)logout.textContent=tr('Դուրս գալ');
    window.dispatchEvent(new Event('rackmap-languagechange'));
  }catch(error){toast(error.message);}
  finally{languageToggle.disabled=false;}
});
document.addEventListener('keydown',e=>{
  if(!window.matchMedia('(max-width:760px)').matches||!ready||$('#dialog').open)return;
  const panel=panelPrefs.left?$('#leftPanel'):(panelPrefs.right&&route().view==='rack'?$('#rightPanel'):null);
  if(!panel)return;
  if(e.key==='Escape'){e.preventDefault();panelPrefs.left=false;panelPrefs.right=false;applyPanels();$('[data-action="toggle-left"]').focus();return;}
  if(e.key==='Tab'){
    const controls=[...panel.querySelectorAll('a[href],button,input,select,textarea')].filter(x=>!x.disabled&&x.type!=='hidden'&&x.getClientRects().length);
    if(!controls.length)return;const first=controls[0],last=controls.at(-1),active=document.activeElement;
    if(e.shiftKey&&(!panel.contains(active)||active===first)){e.preventDefault();last.focus();}
    else if(!e.shiftKey&&(!panel.contains(active)||active===last)){e.preventDefault();first.focus();}
  }
});
actions.retry=init;
let liveConnection=null,liveUrl='',liveConnected=false,liveRevision=null,liveOnline=0,liveUsers=[],liveLastUpdated=0;
function stopLive(){
  liveConnection?.close();liveConnection=null;liveConnected=false;
  if(liveUrl){const leave=new URL(liveUrl,location.href);leave.pathname='/api/live/leave';navigator.sendBeacon?.(leave.pathname+leave.search,new Blob(['{}'],{type:'application/json'}));}
  liveUrl='';
}
function maintainLive(){
  if(!ready||!activeCompanyId||resetInProgress||document.visibilityState==='hidden'){
    stopLive();updateLiveLabel();return;
  }
  if(personal()){
    stopLive();updateLiveLabel();return;
  }
  const url=companyUrl('/api/live?client='+encodeURIComponent(liveSessionId));
  if(url!==liveUrl){
    stopLive();liveUrl=url;liveRevision=null;liveLastUpdated=0;liveUsers=[];liveOnline=0;
    liveConnection=RackLive.connect(url,snapshot=>{
      if(liveUrl!==url)return;
      liveOnline=snapshot.online;liveUsers=Array.isArray(snapshot.users)?snapshot.users:[];companies=snapshot.companies;liveLastUpdated=Date.now();
      if(document.activeElement!==$('#companySelect'))renderCompanySelect();
      liveRevision=companies.find(x=>x.id===activeCompanyId)?.revision;
      if(liveRevision!==undefined&&liveRevision!==revision)refreshCurrentDatabase();
      updateLiveLabel();
    },connected=>{if(liveUrl!==url)return;liveConnected=connected;updateLiveLabel();});
  }
  updateLiveLabel();
}
function updateLiveLabel(){
  const btn=$('#onlineCount');if(!btn)return;
  btn.hidden=!ready;
  const badge=$('#liveBadge');
  if(personal()){
    if(badge){badge.textContent='1';badge.dataset.connected='true';}
    btn.title=tr('Այս սարքում')+' (1)';
    return;
  }
  const count=liveOnline||(liveUsers.length||1);
  if(badge){badge.textContent=liveConnected?String(count):'…';badge.dataset.connected=String(liveConnected);}
  const names=liveUsers.map(x=>x.name).filter(Boolean);
  const lastSeen=liveLastUpdated?tr('Վերջին թարմացում')+': '+new Date(liveLastUpdated).toLocaleString(globalThis.RackI18n?.locale||'hy-AM'):'';
  btn.title=liveConnected?(tr('Առցանց օգտատերեր')+' ('+count+')'+(names.length?':\n'+names.join('\n'):'')+(lastSeen?'\n'+lastSeen:'')):tr('Cloud · Կապը վերականգնվում է…')+(lastSeen?'\n'+lastSeen:'');
}
function renderLiveUsersModal(){
  const isPers=personal();
  const count=isPers?1:liveConnected?(liveOnline||(liveUsers.length||1)):0;
  const defaultUser={id:'current',name:state.company?`${state.company} (${tr('Այս սարքում')})`:tr('Այս սարքում (դուք)')};
  const items=isPers?[defaultUser]:liveConnected?(liveUsers.length?liveUsers:[defaultUser]):[];
  const listHtml=items.map(u=>{
    const rawName=u.name||u.id||tr('Անհայտ օգտատեր');
    const isPin=String(rawName).toUpperCase().includes('PIN')||String(u.id).startsWith('pin:');
    const badgeText=isPin?'PIN':(rawName.split(' ').map(p=>p[0]).join('').slice(0,2).toUpperCase()||'U');
    return `<li class="live-dialog-user">
      <div class="live-user-avatar">${esc(badgeText)}</div>
      <div class="live-user-details">
        <strong>${esc(rawName)}</strong>
        <span class="live-user-tag"><span class="live-pulse-dot"></span>${tr('Ակտիվ հիմա')}</span>
      </div>
    </li>`;
  }).join('');
  const body=`<div class="live-modal-content">
    <div class="live-modal-summary">
      <span class="live-pulse-dot"></span>
      <span>${tr('Առցանց օգտատերեր')}: <strong>${count}</strong></span>
    </div>
    ${!isPers&&!liveConnected?`<p class="hint">${tr('Cloud · Կապը վերականգնվում է…')}</p>`:`<ul class="live-modal-list">${listHtml}</ul>`}
    ${!isPers&&liveLastUpdated?`<p class="hint">${tr('Վերջին թարմացում')}: ${esc(new Date(liveLastUpdated).toLocaleString(globalThis.RackI18n?.locale||'hy-AM'))}</p>`:''}
    <p class="hint" style="margin-top:16px">${isPers?tr('Անձնական ռեժիմ · տվյալները պահպանվում են այս բրաուզերում։'):tr('Միացված մասնակիցները կարող են իրական ժամանակում տեսնել և խմբագրել տվյալները։')}</p>
  </div>`;
  modal(tr('Առցանց մասնակիցներ'),body);
}
window.addEventListener('pagehide',stopLive);
document.addEventListener('visibilitychange',maintainLive);
let refreshInFlight=false;
async function refreshCurrentDatabase(){
  const busy=()=>modeBusy||!ready||companyBusy||dirty||saving||conflict||portDraftDirty||(typeof mapController!=='undefined'&&mapController?.busy?.())||$('#dialog').open||document.querySelector('input:focus,textarea:focus,select:focus');
  if(refreshInFlight||busy()||document.visibilityState==='hidden')return;
  const pollingCompany=activeCompanyId,pollingMode=storageMode;
  const current=()=>pollingMode===storageMode&&pollingCompany===activeCompanyId&&!busy();
  refreshInFlight=true;
  try{
    const head=await api('/api/revision');if(!current())return;
    if(head.revision===revision){if(mergedNeedsRender){render();mergedNeedsRender=false;}status(tr('Պահված է'));await refreshCompanies();return;}
    const data=await api('/api/state');if(!current())return;
    D.validate(data.state);state=data.state;revision=data.revision;render();status(tr('Թարմացված է'));
  }catch{if(current())status(tr('Կապը ընդհատված է'),true);}
  finally{refreshInFlight=false;}
}
setInterval(()=>{maintainLive();if(personal()||!liveConnected||liveRevision!==revision||mergedNeedsRender)refreshCurrentDatabase();},1000);
window.addEventListener('online',refreshCurrentDatabase);
window.addEventListener('focus',refreshCurrentDatabase);
window.addEventListener('pageshow',refreshCurrentDatabase);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refreshCurrentDatabase();});
init();
