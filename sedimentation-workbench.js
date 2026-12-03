// 沈降分析ワークベンチ
// 画面を離れても進行中データを保持し、複数工事・複数試料を1画面で並行管理する。
(function(){
  const STORAGE_KEY='soilnote-sedimentation-runs-v1';
  const SAMPLE_CONTAINER='sedSampleContainerNo';
  const TIMES=Array.isArray(window.SED_TIMES_EXT)?window.SED_TIMES_EXT:(typeof SED_TIMES_EXT!=='undefined'?SED_TIMES_EXT:[1,2,5,15,30,60,240,1440]);
  let renderTimer=null;
  let saveTimer=null;
  let pendingFinalSubmit=null;

  const esc=v=>typeof escapeHtml==='function'?escapeHtml(v):String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[c]));
  const uidLocal=()=>typeof uid==='function'?uid():`${Date.now()}-${Math.random().toString(16).slice(2)}`;

  function localRuns(){
    try{
      const x=JSON.parse(localStorage.getItem(STORAGE_KEY));
      return Array.isArray(x)?x:[];
    }catch{return [];}
  }
  function runStamp(run){
    const n=new Date(run?.updatedAt||run?.createdAt||0).getTime();
    return Number.isFinite(n)?n:0;
  }
  const hasReading=v=>v!==null&&v!==undefined&&String(v).trim()!=='';
  const sameRun=(a,b)=>a?.id===b?.id&&a?.projectId===b?.projectId
    &&String(a?.startAt||'')===String(b?.startAt||'')
    &&String(a?.grainTestId||'')===String(b?.grainTestId||'')
    &&String(a?.fields?.sample||a?.sample||'')===String(b?.fields?.sample||b?.sample||'')
    &&String(a?.fields?.[SAMPLE_CONTAINER]||a?.sampleContainerNo||'')===String(b?.fields?.[SAMPLE_CONTAINER]||b?.sampleContainerNo||'');
  function protectReadings(newer,older){
    if(!sameRun(newer,older))return newer;
    const fields={...(newer.fields||{})};
    TIMES.forEach((_,i)=>{const k='sed_r_'+i;if(!hasReading(fields[k])&&hasReading(older.fields?.[k]))fields[k]=older.fields[k];});
    return {...newer,fields};
  }
  let journalWarning=false;
  function journalRuns(runs){
    try{
      for(const r of runs){
        if(!r?.id||!r.projectId)continue;
        const readings=TIMES.map((_,i)=>String(r.fields?.['sed_r_'+i]??''));
        if(!readings.some(hasReading))continue;
        const key='soilnote-sed-reading-history-v1:'+r.projectId+':'+r.id;
        const history=JSON.parse(localStorage.getItem(key)||'[]');
        const entry={startAt:r.startAt,grainTestId:r.grainTestId,sample:r.fields?.sample||r.sample,container:r.fields?.[SAMPLE_CONTAINER]||r.sampleContainerNo,readings,at:r.updatedAt||new Date().toISOString()};
        const prev=history[history.length-1];
        if(prev&&JSON.stringify({...prev,at:null})===JSON.stringify({...entry,at:null}))continue;
        history.push(entry);localStorage.setItem(key,JSON.stringify(history));
      }
    }catch(error){console.error('沈降測定履歴の保存失敗',error);if(!journalWarning){journalWarning=true;alert('沈降の履歴バックアップを保存できませんでした。測定値を紙にも記録してください。');}}
  }
  function mergeRunLists(lists){
    const map=new Map();
    lists.forEach(list=>(Array.isArray(list)?list:[]).forEach(run=>{
      if(!run?.id||!run.projectId)return;
      const key=String(run.id);
      const old=map.get(key);
      const incoming=runStamp(run),previous=runStamp(old);
      if(!old||incoming>previous
        ||(incoming===previous&&run.status==='finished'&&old.status!=='finished')){
        map.set(key,old?protectReadings(run,old):run);
      }else if(old){map.set(key,protectReadings(old,run));}
    }));
    return [...map.values()].sort((a,b)=>String(a.id).localeCompare(String(b.id)));
  }
  function loadRuns(){
    // A project is already shared by cloud-sync.js. Include its live runs,
    // then reconcile with this device's offline cache by ID and timestamp.
    const projects=Array.isArray(state?.data?.projects)?state.data.projects:[];
    return mergeRunLists([localRuns(),...projects.map(p=>p.sedimentationRuns)]);
  }
  function saveRuns(runs){
    const now=new Date().toISOString();
    const existing=loadRuns(),wanted=new Map();
    (Array.isArray(runs)?runs:[]).forEach(run=>{if(run?.id)wanted.set(String(run.id),run);});
    // A removed run becomes a finished tombstone so another device cannot
    // resurface it from a cached copy during the next cloud merge.
    const next=existing.map(run=>wanted.has(String(run.id))
      ?wanted.get(String(run.id))
      :{...run,status:'finished',updatedAt:now});
    for(const run of wanted.values()){
      if(!existing.some(old=>String(old.id)===String(run.id)))next.push(run);
    }
    const unified=mergeRunLists([next]);
    journalRuns([...localRuns(),...unified]);
    localStorage.setItem(STORAGE_KEY,JSON.stringify(unified));
    let changed=false;
    const projects=Array.isArray(state?.data?.projects)?state.data.projects:[];
    projects.forEach(project=>{
      const related=unified.filter(run=>run.projectId===project.id);
      const current=Array.isArray(project.sedimentationRuns)?project.sedimentationRuns:[];
      if(JSON.stringify(related)!==JSON.stringify(current)){
        project.sedimentationRuns=related.map(run=>({...run}));
        project.updatedAt=now;
        changed=true;
      }
    });
    if(changed&&typeof saveData==='function')saveData();
  }
  function projectById(id){
    try{return state?.data?.projects?.find(p=>p.id===id)||null;}catch{return null;}
  }
  function current(){
    try{return currentProject?.()||null;}catch{return null;}
  }
  function readingsComplete(fields){
    return Boolean(fields?.useSedimentation)
      &&TIMES.every((_,i)=>String(fields[`sed_r_${i}`]??'').trim()!=='');
  }
  function isSavedComplete(run){
    const p=projectById(run.projectId);if(!p)return false;
    const sample=String(run.fields?.sample||run.sample||'').trim();
    const container=String(run.fields?.[SAMPLE_CONTAINER]||run.sampleContainerNo||'').trim();
    return (p.tests||[]).some(test=>{
      if(test.type!=='grain')return false;
      const finalDone=Boolean(test.sedimentation?.valid
        &&test.sedimentation.rows?.length===TIMES.length);
      const draftDone=Boolean(test.draft&&readingsComplete(test.draftFields));
      if(!finalDone&&!draftDone)return false;
      if(run.grainTestId)return test.id===run.grainTestId;
      const testContainer=draftDone
        ?test.draftFields?.[SAMPLE_CONTAINER]
        :test.sedimentation.settings?.sampleContainerNo;
      return Boolean(sample&&container
        &&String(test.sample||'').trim()===sample
        &&String(testContainer||'').trim()===container);
    });
  }

  function serializeForm(){
    const form=document.getElementById('grainForm');
    const fields={};
    if(!form)return fields;
    [...form.elements].forEach(el=>{
      if(!el.name||['submit','button','reset'].includes(el.type))return;
      if(el.type==='radio'){
        if(el.checked)fields[el.name]=el.value;
      }else fields[el.name]=el.type==='checkbox'?Boolean(el.checked):el.value;
    });
    return fields;
  }

  function applyFields(fields){
    const form=document.getElementById('grainForm');
    if(!form||!fields)return;
    Object.entries(fields).forEach(([name,value])=>{
      const controls=form.elements[name];if(!controls)return;
      const list=(typeof controls.length==='number'&&!controls.tagName)?[...controls]:[controls];
      list.forEach(el=>{
        if(el.type==='checkbox')el.checked=Boolean(value);
        else if(el.type==='radio')el.checked=String(el.value)===String(value);
        else el.value=value??'';
      });
    });
    form.dispatchEvent(new Event('input',{bubbles:true}));
    form.dispatchEvent(new Event('change',{bubbles:true}));
    try{updateSedimentationVisibility?.();}catch{}
    try{updateSedimentationPreview?.();}catch{}
  }

  function activeRunId(){return document.getElementById('grainForm')?.dataset?.sedRunId||'';}
  function runById(id,runs=loadRuns()){return runs.find(r=>r.id===id)||null;}

  function runLabel(run){
    const p=projectById(run.projectId);
    return {
      projectName:p?.name||run.projectName||'工事件名未設定',
      cardNo:p?.constructionCardNo||run.constructionCardNo||'',
      sample:String(run.fields?.sample||run.sample||'試料名未入力').trim()||'試料名未入力',
      container:String(run.fields?.[SAMPLE_CONTAINER]||run.sampleContainerNo||'').trim(),
      cylinder:String(run.fields?.cylinderNo||run.cylinderNo||'').trim(),
    };
  }

  function ensureRun(opts={}){
    const form=document.getElementById('grainForm');
    const p=current();
    if(!form||!p)return null;
    let runs=loadRuns();
    const editId=state?.editingTestId||'';
    const sample=String(form.elements.sample?.value||'').trim();
    const container=String(form.elements[SAMPLE_CONTAINER]?.value||'').trim();
    let run=runById(activeRunId(),runs);
    if(run&&run.projectId!==p.id)run=null;
    // Switching to a different sample must not overwrite the previous run.
    if(run&&!editId&&sample&&String(run.fields?.sample||run.sample||'').trim()
      &&String(run.fields?.sample||run.sample||'').trim()!==sample)run=null;
    // Reuse the same workbench run when editing an existing grain test.
    if(!run&&editId)run=runs.find(r=>r.projectId===p.id&&r.grainTestId===editId)||null;
    if(!run&&sample){
      const matches=runs.filter(r=>r.projectId===p.id
        &&String(r.fields?.sample||r.sample||'').trim()===sample
        &&String(r.fields?.[SAMPLE_CONTAINER]||r.sampleContainerNo||'').trim()===container
        &&r.status!=='finished'&&r.status!=='deleted');
      if(matches.length===1)run=matches[0];
    }
    if(!run){
      run={
        id:uidLocal(),projectId:p.id,projectName:p.name||'',constructionCardNo:p.constructionCardNo||'',
        createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),startAt:null,status:'prepared',fields:{}
      };
      runs.push(run);
      form.dataset.sedRunId=run.id;
    }
    if(opts.startNow&&TIMES.some((_,i)=>hasReading(run.fields?.['sed_r_'+i]))){
      alert('この沈降分析にはすでに測定値があります。開始時刻と測定値を保護するため再開始しません。新しい試験は別の試料として登録してください。');
      return null;
    }
    run.projectId=p.id;
    if(editId)run.grainTestId=editId;
    form.dataset.sedRunId=run.id;
    run.projectName=p.name||run.projectName||'';
    run.constructionCardNo=p.constructionCardNo||run.constructionCardNo||'';
    const previousFields=run.fields||{};
    const nextFields=serializeForm();
    const sameSample=String(previousFields.sample||run.sample||'')===String(nextFields.sample||'')&&String(previousFields[SAMPLE_CONTAINER]||run.sampleContainerNo||'')===String(nextFields[SAMPLE_CONTAINER]||'');
    if(sameSample&&!opts.startNow){
      TIMES.forEach((_,i)=>{const k='sed_r_'+i;if(hasReading(previousFields[k])&&(!hasReading(nextFields[k])||opts.readingKey!==k))nextFields[k]=previousFields[k];});
    }
    journalRuns([run]);
    run.fields=nextFields;
    run.sample=String(run.fields.sample||'').trim();
    run.sampleContainerNo=String(run.fields[SAMPLE_CONTAINER]||'').trim();
    run.cylinderNo=String(run.fields.cylinderNo||'').trim();
    run.updatedAt=new Date().toISOString();
    if(opts.startNow){
      const now=new Date();
      run.startAt=now.toISOString();
      run.status='active';
      const hh=String(now.getHours()).padStart(2,'0');
      const mm=String(now.getMinutes()).padStart(2,'0');
      if(form.elements.sedStartTime){form.elements.sedStartTime.value=`${hh}:${mm}`;run.fields.sedStartTime=`${hh}:${mm}`;}
    }
    saveRuns(runs);
    updateWorkbenchButton();
    renderWorkbench();
    return run;
  }

  function inferStartAtFromClock(clock){
    if(!/^\d{1,2}:\d{2}$/.test(String(clock||'')))return null;
    const [h,m]=String(clock).split(':').map(Number);
    if(!Number.isFinite(h)||!Number.isFinite(m))return null;
    const now=new Date();
    const d=new Date(now);d.setHours(h,m,0,0);
    if(d.getTime()-now.getTime()>6*3600e3)d.setDate(d.getDate()-1);
    return d.toISOString();
  }

  function autosaveCurrent(event){
    const form=document.getElementById('grainForm');
    if(!form?.elements?.useSedimentation?.checked)return;
    clearTimeout(saveTimer);
    // All 8 readings are complete: reopening a draft must not spawn a new run.
    // Existing active runs may still be updated until the grain draft is saved.
    if(!activeRunId()&&TIMES.every((_,i)=>
      String(form.elements[`sed_r_${i}`]?.value??'').trim()!=='')){
      // Restoring an already-saved test should not create a second run;
      // entering all 8 readings for the first time still must be saved.
      const existing=current()?.tests?.find(t=>t.type==='grain'&&t.id===state?.editingTestId);
      if(existing&&(existing.sedimentation?.valid
        ||(existing.draft&&readingsComplete(existing.draftFields))))return;
    }
    if(/^sed_r_[0-7]$/.test(event?.target?.name||'')&&event.isTrusted&&hasReading(event.target.value)&&Number.isFinite(Number(event.target.value))){
      const run=ensureRun({readingKey:event.target.name});
      if(event.type==='change'&&run&&readingsComplete(run.fields))autoSaveCompletedSedimentation(run);
      return;
    }
    // Immediately back up the 24-hour field, even before the user taps Save
    // or navigates away. Finalize when the input is committed or settles.
    if(event?.target?.name===`sed_r_${TIMES.length-1}`){
      const run=ensureRun();
      if(event.type==='change'&&run&&readingsComplete(run.fields)){
        autoSaveCompletedSedimentation(run);return;
      }
    }
    saveTimer=setTimeout(()=>{
      const run=ensureRun();if(!run)return;
      if(!run.startAt){
        const fields=run.fields||{};
        const hasReading=TIMES.some((_,i)=>String(fields[`sed_r_${i}`]||'').trim()!=='');
        if(hasReading){
          const runs=loadRuns();const x=runById(run.id,runs);
          if(x&&!x.startAt){x.startAt=inferStartAtFromClock(fields.sedStartTime)||new Date().toISOString();x.status='active';x.updatedAt=new Date().toISOString();saveRuns(runs);}
        }
      }
      if(readingsComplete(run.fields)&&autoSaveCompletedSedimentation(run))return;
      updateWorkbenchButton();renderWorkbench();
    },450);
  }

  function injectSampleContainer(){
    const form=document.getElementById('grainForm');
    if(!form||form.elements[SAMPLE_CONTAINER])return;
    const grid=form.querySelector('#sedimentationSection .sed-lab-settings, #sedimentationSection .sed-settings');
    if(!grid)return;
    const label=document.createElement('label');
    label.innerHTML=`沈降分析前 試料容器No.<input name="${SAMPLE_CONTAINER}" autocomplete="off" placeholder="例：13" />`;
    grid.insertAdjacentElement('afterbegin',label);
  }

  function injectStartControl(){
    const sec=document.getElementById('sedimentationSection');
    if(!sec||document.getElementById('sedStartRunBtn'))return;
    const box=document.createElement('div');box.className='sed-run-control';
    box.innerHTML=`<div><strong>沈降分析を並行管理</strong><span>開始後は画面を閉じても1・2・5・15…分の読みと進行状態を保持します。</span></div><button type="button" id="sedStartRunBtn" class="primary">▶ 今から開始</button>`;
    sec.insertAdjacentElement('afterbegin',box);
    box.querySelector('#sedStartRunBtn').addEventListener('click',()=>{
      const form=document.getElementById('grainForm');
      if(!form?.elements?.useSedimentation?.checked)return;
      const sample=String(form.elements.sample?.value||'').trim();
      const container=String(form.elements[SAMPLE_CONTAINER]?.value||'').trim();
      if(!sample){alert('試料名 / No. を入力してください。');form.elements.sample?.focus();return;}
      if(!container){alert('取り違え防止のため「沈降分析前 試料容器No.」を入力してください。');form.elements[SAMPLE_CONTAINER]?.focus();return;}
      if(!ensureRun({startNow:true}))return;
      alert('沈降分析を開始しました。画面を閉じても「⏱ 沈降進行中」から続けられます。');
    });
  }

  function nextIndex(run){
    const f=run.fields||{};
    for(let i=0;i<TIMES.length;i++)if(String(f[`sed_r_${i}`]||'').trim()==='')return i;
    return -1;
  }
  function dueAt(run,index){
    if(!run.startAt||index<0)return null;
    const t=new Date(run.startAt).getTime();if(!Number.isFinite(t))return null;
    return t+Number(TIMES[index])*60000;
  }
  function countdown(ms){
    const abs=Math.abs(ms);const total=Math.floor(abs/1000);const h=Math.floor(total/3600);const m=Math.floor((total%3600)/60);const s=total%60;
    const text=h>0?`${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`:`${m}:${String(s).padStart(2,'0')}`;
    return ms>=0?`あと ${text}`:`${text} 超過`;
  }

  function updateWorkbenchButton(){
    const btn=document.getElementById('openSedWorkbenchBtn');if(!btn)return;
    const runs=loadRuns();
    const active=runs.filter(r=>r.status!=='finished'&&r.status!=='deleted'&&!isSavedComplete(r)).length;
    btn.textContent=`⏱ 沈降進行中 ${active}`;
    btn.classList.toggle('has-active',active>0);
  }

  function workbenchCard(run){
    const label=runLabel(run);const ni=nextIndex(run);const due=dueAt(run,ni);const now=Date.now();
    const status=ni<0?'8点入力済み':!run.startAt?'開始待ち':`${TIMES[ni]}分 ${countdown(due-now)}`;
    const readingChips=TIMES.map((t,i)=>{
      const v=String(run.fields?.[`sed_r_${i}`]||'').trim();
      return `<span class="sed-chip ${v?'done':''}">${t}分 ${v?`✓ ${esc(v)}`:'—'}</span>`;
    }).join('');
    const nextInput=ni>=0?`<div class="sed-next-input"><label>次：${TIMES[ni]}分の浮ひょう r<input inputmode="decimal" data-sed-direct-input="${esc(run.id)}" data-index="${ni}" placeholder="例：175" /></label><button type="button" class="primary" data-sed-direct-save="${esc(run.id)}" data-index="${ni}">記録</button></div>`:`<div class="sed-complete">✓ 沈降分析 8点入力済み</div>`;
    return `<article class="sed-run-card" data-run-card="${esc(run.id)}">
      <div class="sed-run-head"><div><p>${esc(label.cardNo?`${label.projectName} ｜ ${label.cardNo}`:label.projectName)}</p><h3>${esc(label.sample)}</h3></div><strong class="sed-run-status">${esc(status)}</strong></div>
      <div class="sed-identifiers"><span>試料容器 No.${esc(label.container||'—')}</span><span>メスシリンダー No.${esc(label.cylinder||'—')}</span></div>
      <div class="sed-chip-row">${readingChips}</div>${nextInput}
      <div class="sed-run-actions">${!run.startAt?`<button type="button" class="ghost" data-sed-start="${esc(run.id)}">今から開始</button>`:''}<button type="button" class="ghost" data-sed-open="${esc(run.id)}">粒度画面を開く</button><button type="button" class="ghost danger" data-sed-remove="${esc(run.id)}">一覧から削除</button></div>
    </article>`;
  }

  function renderWorkbench(){
    const root=document.getElementById('sedWorkbenchList');if(!root)return;
    const runs=loadRuns().filter(r=>r.status!=='finished'&&r.status!=='deleted'&&!isSavedComplete(r));
    runs.sort((a,b)=>{
      const ai=nextIndex(a),bi=nextIndex(b);const ad=dueAt(a,ai)??Infinity,bd=dueAt(b,bi)??Infinity;return ad-bd;
    });
    root.innerHTML=runs.length?runs.map(workbenchCard).join(''):'<div class="empty compact"><strong>進行中の沈降分析はありません</strong><span>粒度試験で「沈降分析を行う」をONにして開始してください。</span></div>';
  }

  function showReadingHistory(){
    const prefix='soilnote-sed-reading-history-v1:';
    const lines=[];
    try{
      for(let i=0;i<localStorage.length;i++){
        const key=localStorage.key(i);if(!key?.startsWith(prefix))continue;
        const ids=key.slice(prefix.length).split(':');
        const project=projectById(ids[0]);
        const rows=JSON.parse(localStorage.getItem(key)||'[]');
        for(const h of rows){
          lines.push([project?.name||ids[0],h.sample||'', '容器 '+(h.container||''),h.startAt?'開始 '+new Date(h.startAt).toLocaleString():'開始未記録',h.at?'記録 '+new Date(h.at).toLocaleString():'',...TIMES.map((t,j)=>t+'分 '+(h.readings?.[j]||'—'))].join(' ｜ '));
        }
      }
    }catch(error){alert('履歴を読み出せませんでした。端末データは削除していません。');return;}
    let dialog=document.getElementById('sedReadingHistoryDialog');
    if(!dialog){
      dialog=document.createElement('dialog');dialog.id='sedReadingHistoryDialog';dialog.className='wide-dialog';
      const title=document.createElement('h2');title.textContent='端末の沈降測定履歴';
      const note=document.createElement('p');note.textContent='入力時の記録です。訂正前の値も含みます。復旧する場合は元の試料・開始時刻と照合してください。';
      const area=document.createElement('textarea');area.id='sedReadingHistoryText';area.readOnly=true;area.rows=14;area.style.width='100%';
      const close=document.createElement('button');close.type='button';close.textContent='閉じる';close.addEventListener('click',()=>dialog.close());
      dialog.append(title,note,area,close);document.body.appendChild(dialog);
    }
    dialog.querySelector('textarea').value=lines.length?lines.join('\n\n'):'この端末には更新後の測定履歴がまだありません。';
    if(!dialog.open)dialog.showModal();
  }
  function injectWorkbench(){
    if(!document.getElementById('openSedWorkbenchBtn')){
      const top=document.querySelector('.topbar');
      const newBtn=document.getElementById('newProjectBtn');
      if(top&&newBtn){
        const b=document.createElement('button');b.id='openSedWorkbenchBtn';b.type='button';b.className='sed-workbench-btn';b.textContent='⏱ 沈降進行中 0';
        newBtn.insertAdjacentElement('beforebegin',b);
        b.addEventListener('click',()=>{renderWorkbench();document.getElementById('sedWorkbenchDialog')?.showModal();});
      }
    }
    if(!document.getElementById('sedWorkbenchDialog')){
      const d=document.createElement('dialog');d.id='sedWorkbenchDialog';d.className='wide-dialog sed-workbench-dialog';
      d.innerHTML=`<div class="dialog-head"><div><p class="eyebrow">SEDIMENTATION</p><h2>沈降分析・進行中</h2></div><button type="button" class="icon-btn" id="closeSedWorkbench">×</button></div><p class="hint">工事件名を切り替えず、ここで複数試料の次の浮ひょう読みを直接記録できます。期限が近い順に並びます。</p><div id="sedWorkbenchList" class="sed-workbench-list"></div>`;
      document.body.appendChild(d);
      d.querySelector('#closeSedWorkbench').addEventListener('click',()=>d.close());
      const history=document.createElement('button');history.type='button';history.className='ghost';history.textContent='端末の測定履歴';history.addEventListener('click',showReadingHistory);
      d.querySelector('#sedWorkbenchList').insertAdjacentElement('beforebegin',history);
    }
    if(!document.getElementById('sedWorkbenchStyles')){
      const s=document.createElement('style');s.id='sedWorkbenchStyles';s.textContent=`
        .topbar{gap:8px}.sed-workbench-btn{margin-left:auto;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.12);color:inherit;border-radius:12px;padding:10px 12px;font-weight:800}.topbar #newProjectBtn{margin-left:0}.sed-workbench-btn.has-active{box-shadow:0 0 0 2px rgba(255,255,255,.2) inset}
        .sed-run-control{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 14px;padding:12px 14px;border-radius:14px;background:#eef8f3;border:1px solid #cfe2da}.sed-run-control strong{display:block}.sed-run-control span{display:block;margin-top:3px;font-size:11px;color:#5e6f69}
        .sed-workbench-dialog{width:min(96vw,980px);max-width:none;padding:18px}.sed-workbench-list{display:grid;gap:12px}.sed-run-card{border:1px solid var(--line,#dfe7e4);border-radius:16px;padding:14px;background:#fff}.sed-run-head{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}.sed-run-head p{font-size:11px;color:var(--muted,#6b7774);margin:0 0 3px}.sed-run-head h3{margin:0}.sed-run-status{font-size:14px;color:#0b5136;white-space:nowrap}.sed-identifiers{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}.sed-identifiers span{padding:6px 9px;border-radius:999px;background:#f1f5f3;font-size:12px;font-weight:800}.sed-chip-row{display:flex;gap:6px;flex-wrap:wrap}.sed-chip{font-size:11px;padding:5px 7px;border-radius:8px;background:#f4f5f5;color:#77817e}.sed-chip.done{background:#e7f4ee;color:#155343;font-weight:800}.sed-next-input{display:grid;grid-template-columns:1fr auto;gap:8px;align-items:end;margin-top:12px;padding-top:12px;border-top:1px solid var(--line,#dfe7e4)}.sed-next-input label{margin:0}.sed-next-input input{margin-top:5px}.sed-complete{margin-top:12px;padding:10px;border-radius:10px;background:#e7f4ee;color:#155343;font-weight:800}.sed-run-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.sed-run-actions .danger{color:#a53636;border-color:#e2bcbc}.sed-workbench-dialog::backdrop{background:rgba(0,0,0,.45)}
        @media(max-width:680px){.topbar{flex-wrap:wrap}.sed-workbench-btn{order:3;width:100%;margin-left:0}.sed-run-control{align-items:stretch;flex-direction:column}.sed-run-control button{width:100%}.sed-run-head{display:block}.sed-run-status{display:block;margin-top:6px}.sed-next-input{grid-template-columns:1fr}.sed-next-input button{width:100%}}
      `;document.head.appendChild(s);
    }
    updateWorkbenchButton();renderWorkbench();
  }


  // Complete hydrometer readings are written into the corresponding grain
  // test, not only the workbench cache. This also works when another project
  // is currently on screen.
  function matchingGrainTest(run,project){
    const sample=String(run.fields?.sample||run.sample||'').trim();
    const container=String(run.fields?.[SAMPLE_CONTAINER]||run.sampleContainerNo||'').trim();
    const byId=(project.tests||[]).find(t=>t.type==='grain'&&t.id===run.grainTestId);
    if(byId)return byId;
    if(!sample)return null;
    const candidates=(project.tests||[]).filter(t=>t.type==='grain'&&String(t.sample||'').trim()===sample);
    const storedContainer=t=>String(t.draftFields?.[SAMPLE_CONTAINER]
      ||t.sedimentationInputFields?.[SAMPLE_CONTAINER]
      ||t.sedimentation?.settings?.sampleContainerNo||'').trim();
    const exact=candidates.filter(t=>container&&storedContainer(t)===container);
    if(exact.length===1)return exact[0];
    if(exact.length>1)return null;
    // Only infer from a sample name when it uniquely identifies the test.
    if(candidates.length===1&&!storedContainer(candidates[0]))return candidates[0];
    return null;
  }

  // The grain draft button must reuse the test already created by the
  // 24-hour autosave. Previously it could create a second 'grain' test.
  function resolveGrainDraft(fields,projectId){
    const project=projectById(projectId);if(!project||!readingsComplete(fields))return null;
    const sample=String(fields.sample||'').trim();
    const container=String(fields[SAMPLE_CONTAINER]||'').trim();
    const active=runById(activeRunId());
    if(active?.projectId===projectId){
      const linked=matchingGrainTest(active,project);
      if(linked)return linked;
    }
    const storedContainer=test=>String(test.draftFields?.[SAMPLE_CONTAINER]
      ||test.sedimentationInputFields?.[SAMPLE_CONTAINER]
      ||test.sedimentation?.settings?.sampleContainerNo||'').trim();
    const candidates=(project.tests||[]).filter(test=>
      test.type==='grain'&&test.sedimentationAutoSavedAt
      &&String(test.sample||'').trim()===sample
      &&(!container||!storedContainer(test)||storedContainer(test)===container)
      &&TIMES.every((_,i)=>String(test.sedimentationInputFields?.[`sed_r_${i}`]
        ??test.draftFields?.[`sed_r_${i}`]??'').trim()===String(fields[`sed_r_${i}`]??'').trim()));
    return candidates.length===1?candidates[0]:null;
  }

  function mergedReadingFields(run,test){
    const fields={...(test?.draftFields||test?.sedimentationInputFields||{})};
    Object.entries(run.fields||{}).forEach(([name,value])=>{
      if(typeof value==='boolean'||String(value??'').trim()!==''||!(name in fields))fields[name]=value;
    });
    fields.useSedimentation=true;
    fields.sample=String(run.fields?.sample||run.sample||test?.sample||'').trim();
    const hasValue=value=>value!==null&&value!==undefined&&String(value).trim()!=='';
    if(!hasValue(fields.fineDryMass)){
      const mass=[test?.draftFields?.fineDryMass,test?.grainMassBackup?.fineDryMass,
        test?.sedimentation?.settings?.ms1].find(hasValue);
      if(hasValue(mass))fields.fineDryMass=String(mass);
    }
    if(!hasValue(fields.twoMmPassRatio)){
      const prior=test?.sedimentation?.settings?.twoMmPassRatio;
      if(hasValue(prior))fields.twoMmPassRatio=String(prior);
      else if(Number(test?.totalDryMass)>0&&Array.isArray(test?.sieves)){
        const retained=test.sieves.filter(row=>Number(row.size)>=2&&row.retained!=null)
          .reduce((sum,row)=>sum+Number(row.retained||0),0);
        fields.twoMmPassRatio=String(Math.max(0,Math.min(100,
          (Number(test.totalDryMass)-retained)/Number(test.totalDryMass)*100)));
      }
    }
    return fields;
  }

  function sedimentationFromSnapshot(fields){
    if(typeof getSedimentationPayloadExt!=='function')return null;
    const elements={};
    Object.entries(fields).forEach(([name,value])=>{
      elements[name]={value:typeof value==='boolean'?'':String(value??''),checked:Boolean(value)};
    });
    elements.useSedimentation={value:'on',checked:true};
    try{return getSedimentationPayloadExt({elements});}
    catch(error){console.warn('沈降分析の自動計算に失敗しました',error);return null;}
  }

  function showAutoSaveNotice(message,isError=false){
    let notice=document.getElementById('sedAutoSaveNotice');
    if(!notice){
      notice=document.createElement('div');
      notice.id='sedAutoSaveNotice';
      notice.setAttribute('role','status');
      notice.style.cssText='position:fixed;z-index:10090;bottom:calc(18px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);max-width:calc(100vw - 24px);padding:11px 16px;border-radius:12px;color:white;font-size:13px;font-weight:800;box-shadow:0 6px 24px rgba(0,0,0,.25);text-align:center;';
      document.body.appendChild(notice);
    }
    notice.textContent=message;
    notice.style.background=isError?'#a53636':'#17634b';
    notice.style.display='block';
    clearTimeout(showAutoSaveNotice.timer);
    showAutoSaveNotice.timer=setTimeout(()=>{notice.style.display='none';},3600);
  }

  function autoSaveCompletedSedimentation(run,{notify=true}={}){
    if(!run||!readingsComplete(run.fields))return false;
    const project=projectById(run.projectId);
    if(!project)return false;
    const sample=String(run.fields?.sample||run.sample||'').trim();
    if(!sample)return false;
    if(run.status==='finished')return true;
    const now=new Date().toISOString();
    let test=matchingGrainTest(run,project);
    const fields=mergedReadingFields(run,test);
    const payload=sedimentationFromSnapshot(fields);
    const wasDraft=Boolean(test?.draft);
    if(!test){
      test={
        id:uidLocal(),type:'grain',sample,draft:true,
        draftFields:fields,draftSavedAt:now,createdAt:now,updatedAt:now
      };
      project.tests=project.tests||[];
      project.tests.push(test);
    }else if(wasDraft){
      test.draftFields=fields;
      test.draftSavedAt=now;
      test.updatedAt=now;
    }else{
      test.updatedAt=now;
    }
    test.sedimentationInputFields=fields;
    test.sedimentationAutoSavedAt=now;
    if(payload?.valid){
      payload.settings.sampleContainerNo=String(fields[SAMPLE_CONTAINER]||'').trim();
      test.sedimentation=payload;
      delete test.sedimentationPendingFields;
    }else{
      test.sedimentationPendingFields=fields;
    }
    project.updatedAt=now;
    try{
      saveData();
    }catch(error){
      console.error('24時間測定値の自動保存に失敗しました',error);
      if(notify)showAutoSaveNotice('⚠ 自動保存に失敗しました。進行中の記録から再操作してください。',true);
      return false;
    }

    // Keep the workbench's original reading snapshot as a second local
    // backup, but remove this completed run from the active queue.
    const runs=loadRuns(),stored=runById(run.id,runs);
    if(stored){
      stored.status='finished';stored.grainTestId=test.id;
      stored.savedAt=now;stored.updatedAt=now;
      try{saveRuns(runs);}catch(error){console.warn('沈降分析バックアップの保存に失敗しました',error);}
    }
    const form=document.getElementById('grainForm');
    if(form?.dataset?.sedRunId===run.id)delete form.dataset.sedRunId;
    clearTimeout(saveTimer);
    if(current()?.id===project.id)try{renderTests();}catch{}
    try{renderProjects();}catch{}
    updateWorkbenchButton();renderWorkbench();
    if(notify)showAutoSaveNotice(payload?.valid
      ?'✓ 24時間の測定値を自動保存し、粒度試験に反映しました'
      :'✓ 24時間の測定値を粒度試験に途中保存しました（計算条件は要確認）');
    return true;
  }

  function directSave(runId,index,value){
    const runs=loadRuns();const run=runById(runId,runs);if(!run)return;
    const text=String(value||'').trim();if(!text)return;
    const n=Number(text);if(!Number.isFinite(n)){alert('浮ひょうの読みを数値で入力してください。');return;}
    journalRuns([run]);
    run.fields=run.fields||{};run.fields[`sed_r_${index}`]=text;run.updatedAt=new Date().toISOString();
    if(!run.startAt){run.startAt=new Date(Date.now()-Number(TIMES[index])*60000).toISOString();run.status='active';}
    saveRuns(runs);
    const form=document.getElementById('grainForm');
    if(form?.dataset?.sedRunId===runId&&form.elements[`sed_r_${index}`]){
      form.elements[`sed_r_${index}`].value=text;form.dispatchEvent(new Event('input',{bubbles:true}));
    }
    if(readingsComplete(run.fields)&&autoSaveCompletedSedimentation(run))return;
    renderWorkbench();updateWorkbenchButton();
  }

  function startExisting(runId){
    const runs=loadRuns();const run=runById(runId,runs);if(!run)return;
    journalRuns([run]);
    run.startAt=new Date().toISOString();run.status='active';run.updatedAt=new Date().toISOString();
    const now=new Date();const hh=String(now.getHours()).padStart(2,'0'),mm=String(now.getMinutes()).padStart(2,'0');run.fields=run.fields||{};run.fields.sedStartTime=`${hh}:${mm}`;
    saveRuns(runs);renderWorkbench();updateWorkbenchButton();
  }

  function openRun(runId){
    const run=runById(runId);if(!run)return;
    const p=projectById(run.projectId);if(!p){alert('この沈降分析の工事件名が見つかりません。');return;}
    document.getElementById('sedWorkbenchDialog')?.close();
    try{openProject(p.id);}catch{}
    // Restore the original grain test edit ID, otherwise submitting creates a second grain test.
    const sample=String(run.fields?.sample||run.sample||'').trim();
    const candidates=(p.tests||[]).filter(t=>t.type==='grain'&&String(t.sample||'').trim()===sample);
    const existing=(p.tests||[]).find(t=>t.type==='grain'&&t.id===run.grainTestId)
      ||(candidates.length===1?candidates[0]:null);
    if(existing){
      const runs=loadRuns();const linked=runById(runId,runs);
      if(linked&&linked.grainTestId!==existing.id){linked.grainTestId=existing.id;saveRuns(runs);}
      openEditGrain(existing.id);
    }else{
      resetGrainDialog?.();
    }
    const form=document.getElementById('grainForm');
    if(form){form.dataset.sedRunId=run.id;applyFields(run.fields);}
    const dialog=document.getElementById('grainDialog');
    if(dialog&&!dialog.open)dialog.showModal();
  }

  // Grain draft save has its own persistence path. Once all sedimentation
  // readings have been saved there, the workbench entry is no longer active.
  function onGrainDraftSaved(test,fields){
    if(!test?.id)return;
    clearTimeout(saveTimer);
    const form=document.getElementById('grainForm');
    if(!form)return;
    if(readingsComplete(fields)){
      const runs=loadRuns();
      const activeId=activeRunId();
      const related=runs.filter(r=>r.projectId===current()?.id
        &&(r.id===activeId||r.grainTestId===test.id));
      if(related.length){
        const ids=new Set(related.map(r=>r.id));
        saveRuns(runs.filter(r=>!ids.has(r.id)));
      }
      delete form.dataset.sedRunId;
    }else if(fields?.useSedimentation){
      const run=ensureRun();
      if(run&&run.grainTestId!==test.id){
        const runs=loadRuns(),saved=runById(run.id,runs);
        if(saved){saved.grainTestId=test.id;saveRuns(runs);}
      }
    }
    updateWorkbenchButton();renderWorkbench();
  }

  function removeRun(runId){
    const run=runById(runId);if(!run)return;
    // Never let a misplaced Delete tap discard the last, completed reading.
    if(readingsComplete(run.fields)&&!isSavedComplete(run)){
      if(autoSaveCompletedSedimentation(run))return;
      alert('24時間までの記録を粒度試験へ自動保存できないため、削除を中止しました。');
      return;
    }
    const label=runLabel(run);
    if(!confirm(`${label.sample}（試料容器 No.${label.container||'—'}）を進行中一覧から削除しますか？\n保存済みの完成試験データは削除しません。`))return;
    const runs=loadRuns().filter(r=>r.id!==runId);saveRuns(runs);
    const form=document.getElementById('grainForm');if(form?.dataset?.sedRunId===runId)form.dataset.sedRunId='';
    renderWorkbench();updateWorkbenchButton();
  }

  function restoreLatestForCurrentProject(){
    const form=document.getElementById('grainForm');const p=current();if(!form||!p)return;
    const runs=loadRuns().filter(r=>r.projectId===p.id&&r.status!=='finished'&&r.status!=='deleted'&&!isSavedComplete(r)).sort((a,b)=>String(b.updatedAt||'').localeCompare(String(a.updatedAt||'')));
    if(runs.length!==1)return;
    const run=runs[0];form.dataset.sedRunId=run.id;applyFields(run.fields);
  }

  function attachFinalSedimentation(test,payload,containerNo){
    if(!test||!payload?.enabled||!payload?.valid)return;
    test.sedimentation=payload;
    test.sedimentation.settings=test.sedimentation.settings||{};
    test.sedimentation.settings.sampleContainerNo=containerNo||'';
  }

  function installFinalSaveHook(){
    document.addEventListener('submit',e=>{
      if(e.target?.id!=='grainForm')return;
      const form=e.target;
      if(!form.elements.useSedimentation?.checked)return;
      const payload=typeof getSedimentationPayloadExt==='function'?getSedimentationPayloadExt():null;
      if(!payload?.valid){
        e.preventDefault();e.stopImmediatePropagation();
        ensureRun();
        alert('沈降分析はまだ途中です。画面を閉じてもデータは消えません。上の「⏱ 沈降進行中」から続けて、8点入力後に保存してください。');
        return;
      }
      const p=current();if(!p)return;
      const activeRun=runById(activeRunId());
      if(!state?.editingTestId&&activeRun?.grainTestId
        &&p.tests?.some(t=>t.id===activeRun.grainTestId&&t.type==='grain')){
        state.editingTestId=activeRun.grainTestId;
      }
      pendingFinalSubmit={
        projectId:p.id,editId:state?.editingTestId||'',beforeIds:new Set((p.tests||[]).map(t=>t.id)),
        sample:String(form.elements.sample?.value||'').trim(),payload,
        containerNo:String(form.elements[SAMPLE_CONTAINER]?.value||'').trim(),runId:activeRunId()
      };
      setTimeout(()=>{
        const pending=pendingFinalSubmit;pendingFinalSubmit=null;if(!pending)return;
        const pp=projectById(pending.projectId);if(!pp)return;
        if(document.getElementById('grainDialog')?.open)return;
        let test=pending.editId?pp.tests.find(t=>t.id===pending.editId&&t.type==='grain'):null;
        if(!test){
          test=(pp.tests||[]).filter(t=>t.type==='grain'&&!pending.beforeIds.has(t.id)).sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||'')))[0]||null;
        }
        if(!test&&pending.sample){
          test=[...(pp.tests||[])].filter(t=>t.type==='grain'&&!t.draft&&String(t.sample||'')===pending.sample).sort((a,b)=>String(b.updatedAt||b.createdAt||'').localeCompare(String(a.updatedAt||a.createdAt||'')))[0]||null;
        }
        if(!test)return;
        attachFinalSedimentation(test,pending.payload,pending.containerNo);
        try{saveData?.();renderTests?.();}catch{}
        if(pending.runId){saveRuns(loadRuns().filter(r=>r.id!==pending.runId));}
        updateWorkbenchButton();renderWorkbench();
      },0);
    },true);
  }


  // Do not silently delete same-name tests. Offer a repair only when one
  // recent draft came from the 24-hour autosaver and a single older draft
  // looks like its unfinished counterpart.
  function mergeCandidate(autosaved,project){
    if(!autosaved?.draft||!autosaved.sedimentationAutoSavedAt||!project)return null;
    const container=test=>String(test.draftFields?.[SAMPLE_CONTAINER]
      ||test.sedimentationInputFields?.[SAMPLE_CONTAINER]
      ||test.sedimentation?.settings?.sampleContainerNo||'').trim();
    const c=container(autosaved);
    const created=new Date(autosaved.createdAt||autosaved.sedimentationAutoSavedAt).getTime();
    const candidates=(project.tests||[]).filter(t=>
      t.type==='grain'&&t.id!==autosaved.id&&t.draft&&!t.sedimentationAutoSavedAt
      &&String(t.sample||'').trim()===String(autosaved.sample||'').trim()
      &&(!c||!container(t)||c===container(t))
      &&new Date(t.createdAt||0).getTime()<=created);
    return candidates.length===1?candidates[0]:null;
  }

  function mergeDuplicateDraft(autosavedId){
    const project=current();if(!project)return;
    const source=(project.tests||[]).find(t=>t.id===autosavedId);
    const target=mergeCandidate(source,project);
    if(!target){alert('統合対象が見つかりません。試料名と容器No.を確認してください。');return;}
    const fresh={...(source.sedimentationInputFields||{}),...(source.draftFields||{})};
    const original=target.draftFields||{};
    const oldKeys=Object.keys(original);
    const conflicts=oldKeys.filter(key=>key!=='sample'
      &&String(original[key]??'').trim()!==''&&String(fresh[key]??'').trim()!==''
      &&String(original[key])!==String(fresh[key]));
    const explanation=conflicts.length
      ?`共通項目の異なる値が${conflicts.length}件あります。ふるい等は古い入力値、沈降の読みは24時間自動保存側を優先します。\n`
      :'';
    if(!confirm(`同じ試料「${source.sample}」の途中保存2件を1件に統合しますか？\n${explanation}両方の元データを端末にバックアップしてから統合します。`))return;

    const merged={...fresh};
    Object.entries(original).forEach(([key,value])=>{
      if(String(value??'').trim()===''&&typeof value!=='boolean')return;
      if(/^sed_r_\d+$/.test(key)&&String(merged[key]??'').trim()!=='')return;
      merged[key]=value;
    });
    merged.useSedimentation=true;
    const backupKey='soilnote-grain-duplicate-backups-v1';
    try{
      const previous=JSON.parse(localStorage.getItem(backupKey)||'[]');
      const snapshots=Array.isArray(previous)?previous:[];
      snapshots.push({at:new Date().toISOString(),projectId:project.id,
        originalTest:JSON.parse(JSON.stringify(target)),autosavedTest:JSON.parse(JSON.stringify(source))});
      localStorage.setItem(backupKey,JSON.stringify(snapshots.slice(-20)));
    }catch(error){console.error('重複統合前のバックアップに失敗しました',error);
      alert('元データのバックアップに失敗したため、統合は中止しました。');return;}

    const now=new Date().toISOString();
    target.draftFields=merged;target.draft=true;target.updatedAt=now;target.draftSavedAt=now;
    target.sedimentationInputFields={...merged};
    target.sedimentationAutoSavedAt=source.sedimentationAutoSavedAt;
    target.draftFieldLabels={...(source.draftFieldLabels||{}),...(target.draftFieldLabels||{})};
    TIMES.forEach((time,i)=>{
      const key=`sed_r_${i}`;
      if(!target.draftFieldLabels[key])target.draftFieldLabels[key]=`${time}分 / 浮ひょうの読み`;
    });
    const recalculated=sedimentationFromSnapshot(merged);
    if(recalculated?.valid){
      recalculated.settings.sampleContainerNo=String(merged[SAMPLE_CONTAINER]||'');
      target.sedimentation=recalculated;
      delete target.sedimentationPendingFields;
    }else{
      target.sedimentationPendingFields=merged;
    }
    target.grainMassBackup={...(source.grainMassBackup||{}),...(target.grainMassBackup||{})};
    // A tombstone prevents Supabase synchronization from restoring the
    // removed duplicate test ID.
    project.deletedTestIds={...(project.deletedTestIds||{}),[String(source.id)]:now};
    project.tests=project.tests.filter(t=>t.id!==source.id);
    project.updatedAt=now;
    try{saveData();renderTests();renderProjects();}catch(error){
      console.error('重複統合の保存に失敗しました',error);
      alert('統合の保存に失敗しました。確認してください。');return;
    }
    showAutoSaveNotice('✓ 粒度試験の途中保存2件を1件に統合しました');
  }

  function patchEditAndCards(){
    if(typeof resetGrainDialog==='function'&&!resetGrainDialog.__sedWorkbenchPatched){
      const base=resetGrainDialog;
      const wrapped=function(...args){
        const result=base(...args);
        const form=document.getElementById('grainForm');
        if(form)delete form.dataset.sedRunId;
        return result;
      };
      wrapped.__sedWorkbenchPatched=true;resetGrainDialog=wrapped;
    }
    if(typeof openEditGrain==='function'&&!openEditGrain.__sedWorkbenchPatched){
      const base=openEditGrain;
      const wrapped=function(testId){
        base(testId);injectSampleContainer();injectStartControl();
        const p=current();const t=p?.tests?.find(x=>x.id===testId&&x.type==='grain');
        const form=document.getElementById('grainForm');if(!form||!t)return;
        if(t.sedimentation?.settings?.sampleContainerNo)form.elements[SAMPLE_CONTAINER].value=t.sedimentation.settings.sampleContainerNo;
        delete form.dataset.sedRunId;
        // A completed set of readings may have been auto-saved before all
        // calculation settings were available. Restore them for corrections.
        if(!t.draft&&t.sedimentationPendingFields){
          const names=[SAMPLE_CONTAINER,'cylinderNo','hydrometerNo','particleDensity',
            'sedWaterTemp','sedStartTime','sedCorrectionF','dispersant',
            'solutionAddition','fineDryMass',...TIMES.map((_,i)=>`sed_r_${i}`)];
          const pending={useSedimentation:true};
          names.forEach(name=>{
            const value=t.sedimentationPendingFields[name];
            if(value!==undefined&&value!==null&&String(value).trim()!=='')pending[name]=value;
          });
          applyFields(pending);
        }
        if(t.sedimentation?.enabled){
          // Viewing a completed saved test is not a new sedimentation run.
          const runs=loadRuns();
          const run=runs.find(r=>r.projectId===p.id&&r.grainTestId===t.id)
            ||runs.find(r=>r.projectId===p.id&&String(r.fields?.sample||'')===String(t.sample||'')
              &&r.status!=='finished'&&r.status!=='deleted');
          if(run){run.grainTestId=t.id;form.dataset.sedRunId=run.id;saveRuns(runs);}
        }
      };
      wrapped.__sedWorkbenchPatched=true;openEditGrain=wrapped;
    }

    if(typeof renderGrainCard==='function'&&!renderGrainCard.__sedWorkbenchPatched){
      const base=renderGrainCard;
      const wrapped=function(test){
        let html=base(test);
        if(test?.draft){
          const duplicate=mergeCandidate(test,current());
          if(duplicate)html+=`<div class="sed-run-actions"><button type="button" class="ghost" data-sed-merge="${esc(test.id)}">重複候補を確認・統合</button></div>`;
          return html;
        }
        const no=test?.sedimentation?.settings?.sampleContainerNo
          ||test?.sedimentationInputFields?.[SAMPLE_CONTAINER];
        if(no&&(test?.sedimentation?.enabled||test?.sedimentationInputFields)){
          html+=`<div class="grain-wash-card-meta">沈降分析前 試料容器 No.${esc(no)}</div>`;
        }
        if(test?.sedimentationPendingFields){
          html+='<div class="grain-wash-card-meta">✓ 沈降8点自動保存済み（計算条件を確認してください）</div>';
        }
        return html;
      };
      wrapped.__sedWorkbenchPatched=true;renderGrainCard=wrapped;
    }
  }

  document.addEventListener('click',e=>{
    const save=e.target.closest?.('[data-sed-direct-save]');
    if(save){const id=save.dataset.sedDirectSave,index=Number(save.dataset.index);const input=document.querySelector(`[data-sed-direct-input="${CSS.escape(id)}"][data-index="${index}"]`);directSave(id,index,input?.value);return;}
    const start=e.target.closest?.('[data-sed-start]');if(start){startExisting(start.dataset.sedStart);return;}
    const open=e.target.closest?.('[data-sed-open]');if(open){openRun(open.dataset.sedOpen);return;}
    const remove=e.target.closest?.('[data-sed-remove]');if(remove){removeRun(remove.dataset.sedRemove);return;}
    const merge=e.target.closest?.('[data-sed-merge]');if(merge){mergeDuplicateDraft(merge.dataset.sedMerge);return;}
  });

  document.addEventListener('keydown',e=>{
    const input=e.target.closest?.('[data-sed-direct-input]');if(!input||e.key!=='Enter')return;
    e.preventDefault();directSave(input.dataset.sedDirectInput,Number(input.dataset.index),input.value);
  });

  function init(){
    injectSampleContainer();injectStartControl();injectWorkbench();patchEditAndCards();installFinalSaveHook();
    const form=document.getElementById('grainForm');
    form?.addEventListener('input',autosaveCurrent);
    form?.addEventListener('change',autosaveCurrent);
    document.getElementById('grainDialog')?.addEventListener('close',()=>{
      // A completed sedimentation can be part of an unfinished grain draft.
      // Never start a new progress entry just because that dialog closes.
      if(form?.dataset?.keepDraftOnClose==='1')return;
      if(activeRunId()&&form?.elements?.useSedimentation?.checked)ensureRun();
    });
    // "Add grain" must open a blank test, not silently restore another run.
    document.getElementById('addGrainBtn')?.addEventListener('click',()=>setTimeout(()=>{injectSampleContainer();injectStartControl();},0));
    // Recover 8/8 workbench snapshots that were recorded before this update.
    setTimeout(()=>{
      loadRuns().filter(run=>run.status!=='finished'&&run.status!=='deleted'&&readingsComplete(run.fields)
        &&!isSavedComplete(run)).forEach(run=>autoSaveCompletedSedimentation(run,{notify:false}));
    },0);
    // Publish workbench runs saved before shared progress was introduced.
    // Both coworkers need to reopen the updated app once for their existing
    // local measurements to be available to the other device.
    if(localRuns().length)try{saveRuns(loadRuns());}
      catch(error){console.warn('進行中の沈降分析を共有できませんでした',error);}
    renderTimer=setInterval(()=>{if(document.getElementById('sedWorkbenchDialog')?.open)renderWorkbench();updateWorkbenchButton();},1000);
  }

  window.SoilNoteSedimentationWorkbench={onGrainDraftSaved,resolveGrainDraft};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();
