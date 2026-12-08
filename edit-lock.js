// SoilNote collaborative edit lock
// Prevents two devices from editing the same existing test at the same time.
(function(){
  'use strict';

  const CONFIG = window.SOILNOTE_SUPABASE || {};
  const SUPABASE_URL = String(CONFIG.url || '').trim();
  const SUPABASE_KEY = String(CONFIG.publishableKey || CONFIG.anonKey || '').trim();
  const SHARE_KEY = 'soilnote-share-code-v2';
  const NAME_KEY = 'soilnote-editor-name-v1';
  const DEVICE_KEY = 'soilnote-device-id-v1';
  const SUPABASE_JS_VERSION = '2.117.3';
  const CDN = `https://cdn.jsdelivr.net/npm/@supabase/supabase-js@${SUPABASE_JS_VERSION}`;

  let client = null;
  let activeLock = null;
  let activeDialog = null;
  let heartbeatTimer = null;
  let refreshTimer = null;
  let lastLocks = [];
  let opening=false;
  let pendingRelease=Promise.resolve();
  const bypassButtons = new WeakSet();
  const bypassForms = new WeakSet();

  function normalizeCode(v){
    return String(v||'').toUpperCase().replace(/[^0-9A-F]/g,'');
  }

  function shareCode(){
    const code=normalizeCode(localStorage.getItem(SHARE_KEY));
    return code.length===20?code:'';
  }

  function deviceId(){
    let id=localStorage.getItem(DEVICE_KEY);
    if(!id){
      id=`device-${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
      localStorage.setItem(DEVICE_KEY,id);
    }
    return id;
  }

  function editorName(ask=false){
    let name=String(localStorage.getItem(NAME_KEY)||'').trim();
    if(name||!ask)return name;
    name=String(window.prompt('この端末を使う人の名前を入力してください。\n例：吉村、後輩')||'').trim().slice(0,60);
    if(name)localStorage.setItem(NAME_KEY,name);
    return name;
  }

  function currentProjectId(){
    try{return String(state?.currentProjectId||'');}catch{return '';}
  }

  function targetFromButton(button){
    if(!button)return null;
    for(const attr of [...button.attributes]){
      if(attr.name.startsWith('data-edit-')&&attr.value){
        return {projectId:currentProjectId(),testId:String(attr.value)};
      }
    }
    const explicit=button.getAttribute('data-test-id');
    return explicit?{projectId:currentProjectId(),testId:String(explicit)}:null;
  }

  function loadScript(src){
    return new Promise((resolve,reject)=>{
      if(window.supabase?.createClient){resolve();return;}
      const existing=[...document.scripts].find(s=>s.src===src);
      if(existing){
        const started=Date.now();
        const timer=setInterval(()=>{
          if(window.supabase?.createClient){clearInterval(timer);resolve();}
          else if(Date.now()-started>8000){clearInterval(timer);reject(new Error('Supabase SDK timeout'));}
        },50);
        return;
      }
      const s=document.createElement('script');
      s.src=src;s.async=true;s.onload=resolve;s.onerror=reject;
      document.head.appendChild(s);
    });
  }

  function ensureStyle(){
    if(document.getElementById('soilnoteEditLockStyle'))return;
    const style=document.createElement('style');
    style.id='soilnoteEditLockStyle';
    style.textContent=`
      .edit-locked{opacity:.78!important;cursor:not-allowed!important;background:#fff3e8!important;color:#9a3412!important;border-color:#fdba74!important}
    `;
    document.head.appendChild(style);
  }

  async function rpc(name,args){
    if(!client)throw new Error('lock client unavailable');
    return client.rpc(name,args);
  }

  async function acquireLock(projectId,testId,quiet=false){
    const code=shareCode();
    if(!code||!projectId||!testId)return {acquired:true,localOnly:true};
    const name=editorName(!quiet);
    if(!name){
      if(!quiet)window.alert('編集者名を入力しないと共有編集中のロックを開始できません。');
      return {acquired:false,cancelled:true};
    }
    const {data,error}=await rpc('soilnote_lock_acquire',{
      p_code:code,
      p_project_id:String(projectId),
      p_test_id:String(testId),
      p_device_id:deviceId(),
      p_display_name:name
    });
    if(error){
      console.error('[SoilNote Lock] acquire',error);
      if(!quiet)window.alert('編集中ロックの確認に失敗しました。通信状態を確認してください。');
      return {acquired:false,error};
    }
    const row=Array.isArray(data)?data[0]:data;
    if(!row)return {acquired:false,error:new Error('empty lock response')};
    return {
      acquired:!!row.acquired,
      holderName:String(row.holder_name||''),
      holderDeviceId:String(row.holder_device_id||''),
      expiresAt:row.expires_at
    };
  }

  async function releaseLock(lock=activeLock){
    if(!lock)return;
    if(activeLock===lock){activeLock=null;stopHeartbeat();}
    if(lock.renewing)await lock.renewing.catch(()=>{});
    const code=lock.code||shareCode();
    if(!code)return;
    try{
      await rpc('soilnote_lock_release',{
        p_code:code,
        p_project_id:String(lock.projectId),
        p_test_id:String(lock.testId),
        p_device_id:deviceId()
      });
    }catch(err){console.warn('[SoilNote Lock] release',err);}
    refreshLocks();
  }

  function startHeartbeat(){
    stopHeartbeat();
    heartbeatTimer=setInterval(()=>renewActiveLock(false),30000);
  }

  function stopHeartbeat(){
    if(heartbeatTimer){clearInterval(heartbeatTimer);heartbeatTimer=null;}
  }

  function backupKey(lock){
    return 'soilnote-edit-recovery-v1:'+JSON.stringify([lock.code,lock.projectId,lock.testId]);
  }

  function isActiveForm(form){
    return !!(activeLock&&activeDialog?.open&&activeDialog.contains(form));
  }

  function backupForm(lock,form){
    if(!form)return false;
    try{
      const fields=[...form.elements].filter(el=>el.name&&['INPUT','SELECT','TEXTAREA'].includes(el.tagName)&&!['file','button','submit','reset','password'].includes(el.type)).map(el=>({
        name:el.name,type:el.type,value:el.value,checked:el.checked,manual:el.dataset.manual
      }));
      localStorage.setItem(backupKey(lock),JSON.stringify({formId:form.id,fields,at:new Date().toISOString()}));
      return true;
    }catch(error){console.error('[SoilNote Lock] recovery',error);return false;}
  }

  function addRecoveryButton(lock,dialog){
    const form=dialog.querySelector('form');
    const actions=form?.querySelector('.dialog-actions');
    if(!actions)return;
    actions.querySelector('[data-lock-recovery]')?.remove();
    let backup;
    try{backup=JSON.parse(localStorage.getItem(backupKey(lock))||'null');}catch{return;}
    if(!backup||backup.formId!==form.id||!Array.isArray(backup.fields))return;
    const button=document.createElement('button');
    button.type='button';button.className='ghost';button.dataset.lockRecovery='1';button.textContent='端末退避データを復元';
    button.addEventListener('click',()=>{
      if(activeLock!==lock||!dialog.open)return;
      if(!window.confirm('端末に退避した入力値（'+new Date(backup.at).toLocaleString('ja-JP')+'）を画面に復元しますか？ 現在の共有データと異なる場合があります。保存前に必ず内容を確認してください。'))return;
      for(const field of backup.fields){
        const controls=[...form.elements].filter(el=>el.name===field.name&&el.type===field.type);
        for(const el of controls){
          if(el.type==='radio'){if(el.value===field.value)el.checked=field.checked;}
          else if(el.type==='checkbox')el.checked=field.checked;
          else el.value=field.value;
          if(field.manual!==undefined)el.dataset.manual=field.manual;
        }
      }
      form.dispatchEvent(new Event('input',{bubbles:true}));
      form.dispatchEvent(new Event('change',{bubbles:true}));
    });
    actions.prepend(button);
  }

  async function renewActiveLock(showLoss=true){
    const lock=activeLock;
    if(!lock)return true;
    // A confirmed takeover requires reopening against the latest shared data.
    if(!lock.conflicted&&!lock.renewing){
      lock.renewing=(async()=>{
        let result;
        try{result=shareCode()===lock.code?await acquireLock(lock.projectId,lock.testId,true):{acquired:false,error:new Error('share code changed')};}
        catch(error){result={acquired:false,error};}
        if(activeLock!==lock)return false;
        if(result.acquired&& !result.localOnly&&shareCode()===lock.code)return true;
        const other=!!result.holderDeviceId&&result.holderDeviceId!==deviceId();
        if(other){
          lock.conflicted=true;
          stopHeartbeat();
          const form=activeDialog?.querySelector('form');
          backupForm(lock,form);
          refreshLocks();
        }
        // Network errors, missing responses and expired leases are not a change of editor.
        // Keep the lock target and the form; the next heartbeat or save can retry.
        return false;
      })().finally(()=>{lock.renewing=null;});
    }
    const ok=lock.conflicted?false:await lock.renewing;
    if(!ok&&showLoss&&activeLock===lock){
      const saved=backupForm(lock,activeDialog?.querySelector('form'));
      window.alert((lock.conflicted?'別の端末がこの試験を編集中です。共有データを上書きしないため、相手の作業終了後に開き直してください。':'編集ロックを確認できませんでした。通信状態を確認して、もう一度保存してください。')+'\n'+(saved?'入力値はこの端末に退避しました。開き直した場合は「端末退避データを復元」を使用できます。':'端末への退避に失敗しました。画面を閉じず、入力値を控えてください。'));
    }
    return ok;
  }

  async function beforeSave(form){
    if(!isActiveForm(form))return true;
    const lock=activeLock;
    const ok=await renewActiveLock(true);
    return ok&&activeLock===lock&&isActiveForm(form)&&currentProjectId()===lock.projectId;
  }
  window.SoilNoteEditLock={isActiveForm,beforeSave};

  function attachDialogRelease(lock){
    const dialogs=[...document.querySelectorAll('dialog[open]')].filter(d=>d.id!=='cloudShareDialog');
    activeDialog=dialogs[dialogs.length-1]||null;
    if(!activeDialog){pendingRelease=releaseLock(lock);return;}
    const d=activeDialog;
    d.addEventListener('close',()=>{
      if(activeLock!==lock)return;
      if(activeDialog===d)activeDialog=null;
      pendingRelease=releaseLock(lock);
    },{once:true});
    setTimeout(()=>{if(activeLock===lock&&d.open)addRecoveryButton(lock,d);},0);
  }

  async function handleEditClick(e){
    const button=e.target.closest?.('button');
    if(!button)return;
    const target=targetFromButton(button);
    if(!target?.projectId||!target?.testId)return;
    if(!shareCode())return;
    if(bypassButtons.has(button)){bypassButtons.delete(button);return;}

    e.preventDefault();
    e.stopImmediatePropagation();

    if(opening||activeLock)return;
    opening=true;
    let result;
    try{
      await pendingRelease;
      if(currentProjectId()!==target.projectId||!button.isConnected)return;
      result=await acquireLock(target.projectId,target.testId,false);
    }catch(error){window.alert('編集ロックの通信に失敗しました。もう一度お試しください。');return;}
    finally{opening=false;}
    if(!result.acquired){
      if(!result.cancelled&&!result.error){
        const who=result.holderName||'別のユーザー';
        window.alert(`${who}さんがこの試験を編集中です。\n相手が閉じるまで、この試験は訂正できません。`);
      }
      await refreshLocks();
      return;
    }

    activeLock={projectId:target.projectId,testId:target.testId,code:shareCode()};
    startHeartbeat();
    bypassButtons.add(button);
    button.click();
    attachDialogRelease(activeLock);
    refreshLocks();
  }

  async function handleSubmit(e){
    if(!activeLock)return;
    const form=e.target;
    if(!(form instanceof HTMLFormElement))return;
    if(activeDialog&&!activeDialog.contains(form))return;
    if(bypassForms.has(form)){bypassForms.delete(form);return;}

    e.preventDefault();
    e.stopImmediatePropagation();
    const submitter=e.submitter||null;
    const ok=await beforeSave(form);
    if(!ok)return;
    bypassForms.add(form);
    if(submitter&&typeof form.requestSubmit==='function')form.requestSubmit(submitter);
    else if(typeof form.requestSubmit==='function')form.requestSubmit();
  }

  async function refreshLocks(){
    const code=shareCode();
    if(!client||!code){lastLocks=[];applyLockUI();return;}
    try{
      const {data,error}=await rpc('soilnote_lock_list',{p_code:code});
      if(error)throw error;
      lastLocks=Array.isArray(data)?data:[];
      applyLockUI();
    }catch(err){console.warn('[SoilNote Lock] list',err);}
  }

  function applyLockUI(){
    const mine=deviceId();
    document.querySelectorAll('button').forEach(button=>{
      const target=targetFromButton(button);
      if(!target?.testId)return;
      if(!button.dataset.lockOriginalText)button.dataset.lockOriginalText=button.textContent||'訂正';
      const lock=lastLocks.find(l=>String(l.project_id)===String(target.projectId)&&String(l.test_id)===String(target.testId));
      const other=lock&&String(lock.device_id)!==mine;
      if(other){
        button.disabled=true;
        button.dataset.soilnoteLockDisabled='1';
        button.classList.add('edit-locked');
        const text=`${lock.display_name||'他端末'}さん編集中`;
        if(button.textContent!==text)button.textContent=text;
      }else if(button.dataset.soilnoteLockDisabled==='1'){
        button.disabled=false;
        delete button.dataset.soilnoteLockDisabled;
        button.classList.remove('edit-locked');
        const text=button.dataset.lockOriginalText||'訂正';
        if(button.textContent!==text)button.textContent=text;
      }
    });
  }

  function startRefresh(){
    if(refreshTimer)clearInterval(refreshTimer);
    refreshTimer=setInterval(()=>{if(document.visibilityState==='visible')refreshLocks();},5000);
  }

  async function boot(){
    ensureStyle();
    if(!/^https:\/\//.test(SUPABASE_URL)||!SUPABASE_KEY.startsWith('sb_publishable_'))return;
    try{
      if(!window.supabase?.createClient)await loadScript(CDN);
      client=window.supabase.createClient(SUPABASE_URL,SUPABASE_KEY,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
      deviceId();
      document.addEventListener('click',handleEditClick,true);
      document.addEventListener('submit',handleSubmit,true);
      document.addEventListener('visibilitychange',async()=>{
        if(document.visibilityState==='visible'){
          if(activeLock)await renewActiveLock(false);
          await refreshLocks();
        }
      });
      window.addEventListener('focus',()=>{if(activeLock)renewActiveLock(false);refreshLocks();});
      startRefresh();
      await refreshLocks();
    }catch(err){console.error('[SoilNote Lock] boot',err);}
  }

  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();
