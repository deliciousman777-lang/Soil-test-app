// 全試験共通：入力途中の保存・再開
// 完成保存のバリデーションは既存のまま維持し、途中保存だけ入力値をそのまま保持する。
(function(){
  const CONFIGS={
    moistureForm:{type:'moisture',dialog:'moistureDialog',name:'含水比試験',editAttr:'data-edit-moisture'},
    grainForm:{type:'grain',dialog:'grainDialog',name:'粒度試験',editAttr:'data-edit-grain'},
    particleDensityForm:{type:'particleDensity',dialog:'particleDensityDialog',name:'土粒子の密度試験',editAttr:'data-edit-pd'},
    atterbergForm:{type:'atterberg',dialog:'atterbergDialog',name:'液性限界・塑性限界試験',editAttr:'data-edit-atterberg'},
    coneIndexForm:{type:'cone-index',dialog:'coneIndexDialog',name:'締固めた土のコーン指数試験',editAttr:'data-edit-cone-index'},
    compactionForm:{type:'compaction',dialog:'compactionDialog',name:'突固めによる土の締固め試験',editAttr:'data-edit-compaction'},
    mixDesignForm:{type:'mix-design',dialog:'mixDesignDialog',name:'配合試験・供試体作製',editAttr:'data-edit-mix-design'},
    unconfinedForm:{type:'unconfined-compression',dialog:'unconfinedDialog',name:'一軸圧縮試験',editAttr:'data-edit-unconfined'}
  };

  const esc=v=>typeof escapeHtml==='function'?escapeHtml(v):String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot',"'":'&#039;'}[c]));

  function project(){
    try{return currentProject?.()||null;}catch{return null;}
  }

  function testById(id){
    return project()?.tests?.find(t=>t.id===id)||null;
  }

  function configForType(type){
    return Object.values(CONFIGS).find(c=>c.type===type)||null;
  }

  function cleanLabel(text){
    return String(text||'').replace(/🎤/g,'').replace(/\s+/g,' ').trim().slice(0,90);
  }

  function labelFor(el){
    if(el.getAttribute('aria-label'))return cleanLabel(el.getAttribute('aria-label'));
    const label=el.closest('label');
    if(label){
      const clone=label.cloneNode(true);
      clone.querySelectorAll('input,select,textarea,button').forEach(x=>x.remove());
      const text=cleanLabel(clone.textContent);
      if(text)return text;
    }
    const cell=el.closest('td');
    if(cell){
      const row=cell.parentElement;
      const table=el.closest('table');
      const index=[...row.children].indexOf(cell);
      const head=table?.querySelector(`thead tr:last-child > *:nth-child(${index+1})`);
      const rowHead=row?.querySelector('th');
      const parts=[cleanLabel(rowHead?.textContent),cleanLabel(head?.textContent)].filter(Boolean);
      if(parts.length)return parts.join(' / ');
    }
    return el.name||'入力値';
  }

  function serializeForm(form){
    const fields={};
    const labels={};
    [...form.elements].forEach(el=>{
      if(!el.name||['submit','button','reset'].includes(el.type))return;
      if(el.type==='radio'){
        if(el.checked)fields[el.name]=el.value;
        labels[el.name]=labelFor(el);
        return;
      }
      fields[el.name]=el.type==='checkbox'?Boolean(el.checked):el.value;
      labels[el.name]=labelFor(el);
    });
    return {fields,labels};
  }

  function meaningfulCount(fields){
    return Object.entries(fields||{}).filter(([k,v])=>{
      if(typeof v==='boolean')return v;
      if(v===null||v===undefined)return false;
      return String(v).trim()!=='';
    }).length;
  }

  function toast(message){
    let el=document.getElementById('draftSaveToast');
    if(!el){
      el=document.createElement('div');
      el.id='draftSaveToast';
      el.style.cssText='position:fixed;left:50%;bottom:calc(24px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:9999;background:#173f35;color:#fff;padding:11px 16px;border-radius:999px;font-weight:800;font-size:13px;box-shadow:0 8px 28px rgba(0,0,0,.22);opacity:0;transition:opacity .2s;pointer-events:none;';
      document.body.appendChild(el);
    }
    el.textContent=message;el.style.opacity='1';
    clearTimeout(toast._timer);toast._timer=setTimeout(()=>{el.style.opacity='0';},1600);
  }

  function clearDraftMeta(test){
    if(!test)return false;
    const hadDraft=Boolean(test.draft||test.draftFields||test.draftFieldLabels||test.draftSavedAt);
    delete test.draft;
    delete test.draftFields;
    delete test.draftFieldLabels;
    delete test.draftSavedAt;
    delete test.draftExtra;
    return hadDraft;
  }

  // 粒度の質量は、再開や端末同期で空欄が来ても最後の入力値を失わないよう保持する。
  function hasMassValue(value){
    return value!==null && value!==undefined && String(value).trim()!=='';
  }

  function protectGrainMassDraft(fields,test){
    const backup={...(test?.grainMassBackup||{})};
    for(const name of ['totalDryMass','fineDryMass']){
      if(!hasMassValue(fields[name])){
        const previous=[test?.draftFields?.[name],test?.[name],backup[name]].find(hasMassValue);
        if(hasMassValue(previous)) fields[name]=String(previous);
      }
      if(hasMassValue(fields[name])) backup[name]=String(fields[name]);
    }
    return backup;
  }


  // 乾燥待ちの入力がある時だけ「保存」を途中保存へ切り替える。
  // 未使用の任意行は判定せず、NP選択時の液塑性も通常保存する。
  function hasPendingDryMass(form,cfg){
    const fields=serializeForm(form).fields;
    const filled=name=>hasMassValue(fields[name]);
    const pending=(dry,...peers)=>!filled(dry)&&peers.some(filled);
    if(cfg.type==='moisture')return [1,2,3].some(i=>pending(`dryMass${i}`,`wetMass${i}`,`containerMass${i}`,`containerNo${i}`));
    if(cfg.type==='grain')return !filled('totalDryMass');
    if(cfg.type==='particleDensity')return [1,2,3].some(i=>pending(`ms_${i}`,`mb1_${i}`,`t1_${i}`,`pycNo_${i}`));
    if(cfg.type==='atterberg'){
      if(fields.nonPlastic)return false;
      return [1,2,3,4,5,6,7,8,9,10].some(i=>
        pending(`llDry_${i}`,`llWet_${i}`,`llC_${i}`,`llNo_${i}`,`llN_${i}`) ||
        pending(`plDry_${i}`,`plWet_${i}`,`plC_${i}`,`plNo_${i}`)
      );
    }
    if(cfg.type==='cone-index')return [1,2].some(i=>pending(`mb${i}`,`ma${i}`,`mc${i}`,`waterNo${i}`));
    if(cfg.type==='compaction')return [1,2,3,4,5,6,7,8].some(i=>[1,2].some(j=>pending(
      `waterMb_${i}_${j}`,`waterMa_${i}_${j}`,`waterMc_${i}_${j}`,`waterNo_${i}_${j}`
    )));
    if(cfg.type==='mix-design')return [1,2,3].some(i=>pending(`naturalDryMass${i}`,
      `naturalWetMass${i}`,`naturalContainerMass${i}`,`naturalContainerNo${i}`));
    // 一軸は水準別の実測レコードに未乾燥の含水比も保存できる。
    if(cfg.type==='unconfined-compression')return false;
    return false;
  }

  async function saveDraft(form,cfg){
    // Guard every partial-save path, including the dry-mass shortcut and Enter.
    const guard=window.SoilNoteEditLock;
    if(guard?.isActiveForm(form)&&!await guard.beforeSave(form))return;
    if(!document.getElementById(cfg.dialog)?.open)return;
    if(cfg.type==='unconfined-compression'&&window.SoilNoteUnconfinedDraft?.savePartial){
      window.SoilNoteUnconfinedDraft.savePartial();return;
    }
    const p=project();if(!p)return;
    const {fields,labels}=serializeForm(form);
    const now=new Date().toISOString();
    const sample=String(fields.sample??'').trim();
    if(cfg.type==='unconfined-compression'){
      if(!document.getElementById(cfg.dialog)?.open)return;
      if(!sample){alert('試料を選択してください。');return;}
      const sampleId=form.elements.sample?.selectedOptions?.[0]?.dataset?.sampleId;
      if(sampleId)p.activeSampleId=sampleId;
    }
    let test=state.editingTestId?testById(state.editingTestId):null;
    if(test&&test.type!==cfg.type)test=null;
    // 「続き」で再開した元のレコードIDを全試験で優先して再利用する。
    // 一軸の水準切替でeditingTestIdがnullになっても新規レコードを作らない。
    const draftId=form.dataset.draftTestId;
    const linked=draftId?testById(draftId):null;
    if(linked?.type===cfg.type) test=linked;
    if(cfg.type==='unconfined-compression'){
      // 水準ごとの完成済みレコードは途中保存に変換しない。
      // 同じ試料の途中保存IDを再利用する。
      test=window.SoilNoteUnconfinedDraft?.resolve?.()||null;
    }
    if(!test&&cfg.type==='grain'){
      test=window.SoilNoteSedimentationWorkbench?.resolveGrainDraft?.(fields,p.id)||null;
    }
    // Preserve valid readings in the auto-saved test even if a stale
    // grain form is saved after the 24-hour measurement has finished.
    if(cfg.type==='grain'&&test?.sedimentationAutoSavedAt){
      fields.useSedimentation=true;
      for(const [name,old] of Object.entries(test.sedimentationInputFields||{})){
        if(!String(old??'').trim()||name==='sample')continue;
        if(!String(fields[name]??'').trim())fields[name]=old;
      }
    }
    if(cfg.type==='grain'&&test&&String(test.sample||'').trim()===sample&&fields.useSedimentation){
      const old=test.draftFields||test.sedimentationInputFields||{};
      if(String(old.sedSampleContainerNo||'')===String(fields.sedSampleContainerNo||'')){
        for(let i=0;i<8;i++){const k='sed_r_'+i;if(!hasMassValue(fields[k])&&hasMassValue(old[k]))fields[k]=old[k];}
      }
    }
    const grainMassBackup=cfg.type==='grain'?protectGrainMassDraft(fields,test):null;
    const draftExtra=cfg.type==='unconfined-compression'?window.SoilNoteUnconfinedDraft?.snapshot?.():null;

    if(test){
      Object.assign(test,{
        ...(grainMassBackup?{grainMassBackup}:{}),
        ...(draftExtra?{draftExtra}:{}),
        sample,
        draft:true,
        draftFields:fields,
        draftFieldLabels:labels,
        draftSavedAt:now,
        updatedAt:now
      });
    }else{
      test={
        id:uid(),type:cfg.type,sample,
        ...(grainMassBackup?{grainMassBackup}:{}),
        ...(draftExtra?{draftExtra}:{}),
        draft:true,draftFields:fields,draftFieldLabels:labels,
        draftSavedAt:now,createdAt:now,updatedAt:now
      };
      p.tests.push(test);
    }
    if(cfg.type==='unconfined-compression'){
      const sampleId=form.elements.sample?.selectedOptions?.[0]?.dataset?.sampleId;
      if(sampleId)test.sampleId=sampleId;
      form.dataset.draftTestId=test.id;
    }
    p.updatedAt=now;
    saveData();
    form.dataset.keepDraftOnClose='1';
    // Completing sedimentation does not mean the whole grain test is complete.
    // Store the draft, then retire its fully entered sedimentation progress run.
    if(cfg.type==='grain'){
      window.SoilNoteSedimentationWorkbench?.onGrainDraftSaved?.(test,fields);
    }
    document.getElementById(cfg.dialog)?.close();
    state.editingTestId=null;
    renderTests();
    toast('途中保存しました');
  }

  function restoreDraft(test,cfg){
    const form=document.getElementById(Object.keys(CONFIGS).find(id=>CONFIGS[id]===cfg));
    if(!form||!test?.draftFields)return;
    Object.entries(test.draftFields).forEach(([name,value])=>{
      const controls=form.elements[name];if(!controls)return;
      const list=(typeof controls.length==='number'&&!controls.tagName)?[...controls]:[controls];
      list.forEach(el=>{
        if(el.type==='checkbox')el.checked=Boolean(value);
        else if(el.type==='radio')el.checked=String(el.value)===String(value);
        else el.value=value??'';
      });
    });
    form.dataset.draftTestId=test.id;
    if(cfg.type==='unconfined-compression'&&test.draftExtra){
      window.SoilNoteUnconfinedDraft?.restore?.(test.draftExtra);
    }
    form.dispatchEvent(new Event('input',{bubbles:true}));
    form.dispatchEvent(new Event('change',{bubbles:true}));
    // 途中保存から戻した3点の湿潤密度を個別表示・平均表示にも即反映する。
    if(cfg.type==='mix-design') window.SoilNoteMixDensity3?.update?.();
  }

  function ensureDraftButtons(){
    Object.entries(CONFIGS).forEach(([formId,cfg])=>{
      const form=document.getElementById(formId);if(!form||form.dataset.draftEnabled==='1')return;
      form.dataset.draftEnabled='1';
      const actions=form.querySelector('.dialog-actions');if(!actions)return;
      const btn=document.createElement('button');
      btn.type='button';btn.className='ghost draft-save-btn';btn.textContent='途中保存';
      btn.style.cssText='border-color:#8aa99f;color:#155343;background:#f3f8f6;';
      btn.addEventListener('click',()=>saveDraft(form,cfg));
      const cancel=actions.querySelector('.ghost');
      if(cancel)actions.insertBefore(btn,cancel);else actions.insertBefore(btn,actions.firstChild);

      // 未乾燥の測定値があれば、通常の保存ボタンでも先に途中保存する。
      // required属性で送信が止まる前にclickを捕捉する。
      form.addEventListener('click',event=>{
        const button=event.target.closest?.('button');
        if(!button||button.form!==form||button.type==='button'||button.type==='reset')return;
        if(!hasPendingDryMass(form,cfg))return;
        event.preventDefault();event.stopImmediatePropagation();
        saveDraft(form,cfg);
      },true);

      const dialog=document.getElementById(cfg.dialog);
      dialog?.addEventListener('close',()=>{
        const id=form.dataset.draftTestId;
        if(form.dataset.keepDraftOnClose==='1'){
          form.dataset.keepDraftOnClose='';form.dataset.finalSubmitPending='';form.dataset.draftTestId='';return;
        }
        if(form.dataset.finalSubmitPending==='1'&&id){
          const t=testById(id);
          // 一軸の水準別途中保存は、元フォームの保存処理だけが完了判定する。
          // 共通処理で draftFields / draftExtra を削除すると他水準の入力値まで失われる。
          if(t?.draft&&cfg.type!=='unconfined-compression'){
            clearDraftMeta(t);
            saveData();
            renderTests();
          }
        }
        form.dataset.finalSubmitPending='';
        form.dataset.draftTestId='';
      });

      const submit=actions.querySelector('button:not([type="button"]),button[type="submit"]');
      submit?.addEventListener('click',()=>{
        if(!form.dataset.draftTestId)return;
        form.dataset.finalSubmitPending='1';
        setTimeout(()=>{if(document.getElementById(cfg.dialog)?.open)form.dataset.finalSubmitPending='';},0);
      },true);

      // 完成保存は既存フォーム側のバリデーションが成功した時だけダイアログが閉じる。
      // その結果を見てドラフト情報を確実に解除する。クリック・Enter・iPhoneの完了操作すべてに対応。
      form.addEventListener('submit',()=>{
        const id=form.dataset.draftTestId;
        if(!id)return;
        setTimeout(()=>{
          const activeDialog=document.getElementById(cfg.dialog);
          if(activeDialog?.open)return;
          const t=testById(id);
          if(!t?.draft||cfg.type==='unconfined-compression')return;
          if(clearDraftMeta(t)){
            saveData();
            renderTests();
          }
          form.dataset.finalSubmitPending='';
          form.dataset.draftTestId='';
        },0);
      });
    });
  }

  function draftCard(test){
    const cfg=configForType(test.type);
    const id=esc(test.id);
    const sample=esc(test.sample||'試料名未入力');
    const count=meaningfulCount(test.draftFields);
    const containerNo=String(test.draftFields?.sampleContainerNo ?? test.sampleContainerNo ?? '').trim();
    const containerLabel=test.type==='particleDensity' ? `<p><strong>試料容器 No. ${esc(containerNo || '未入力')}</strong></p>` : '';
    const saved=test.draftSavedAt||test.updatedAt||test.createdAt;
    const when=saved?new Date(saved).toLocaleString('ja-JP'):'';
    return `<div class="card-title-row"><div><p class="test-kind">${esc(cfg?.name||'試験データ')}</p><h3>${sample}</h3>${containerLabel}<p>${esc(when)} ｜ <strong style="color:#9a6700">途中保存</strong></p></div><button type="button" class="edit-btn" ${cfg?.editAttr||'data-edit-draft'}="${id}">続き</button></div><div class="value" style="font-size:22px;color:#9a6700">入力途中 <small>${count}項目保存</small></div><div class="meta"><span>あとで続きから入力できます</span></div>`;
  }

  if(typeof renderMoistureCard==='function'){
    const base=renderMoistureCard;
    renderMoistureCard=function(test){if(test?.draft)return draftCard(test);return base(test);};
  }
  if(typeof renderGrainCard==='function'){
    const base=renderGrainCard;
    renderGrainCard=function(test){if(test?.draft)return draftCard(test);return base(test);};
  }

  function openDraftReview(test){
    const dialog=document.getElementById('testReviewDialog');
    const title=document.getElementById('testReviewTitle');
    const body=document.getElementById('testReviewBody');
    if(!dialog||!title||!body)return;
    const cfg=configForType(test.type);
    title.textContent=`${cfg?.name||'試験データ'}・途中保存確認`;
    const entries=Object.entries(test.draftFields||{}).filter(([k,v])=>{
      if(k==='sample')return false;
      if(typeof v==='boolean')return v;
      return v!==null&&v!==undefined&&String(v).trim()!=='';
    });
    const rows=entries.map(([k,v])=>`<tr><th style="text-align:left">${esc(test.draftFieldLabels?.[k]||k)}</th><td style="text-align:left">${typeof v==='boolean'?(v?'ON':'OFF'):esc(v)}</td></tr>`).join('');
    // 一軸は水準切替中の値が draftExtra.cache に保存されるため、確認画面にも表示する。
    const levelCache=test.type==='unconfined-compression'?test.draftExtra?.cache||{}:{};
    const levelRows=Object.entries(levelCache).sort((a,b)=>Number(a[0])-Number(b[0])).map(([level,snapshot])=>{
      const fields=Object.entries(snapshot?.fields||{}).filter(([name,value])=>{
        if(['sample','dosage','dosageManual'].includes(name))return false;
        return value!==null&&value!==undefined&&String(value).trim()!=='';
      });
      const labels=name=>{
        const m=/^(containerNo|ma|mb|mc)([123])$/.exec(name);
        return m?({containerNo:'容器No.',ma:'容器＋湿潤土 ma',mb:'容器＋乾燥土 mb',mc:'容器 mc'}[m[1]]+'（供試体'+m[2]+'）'):name;
      };
      const tr=fields.map(([name,value])=>`<tr><th style="text-align:left">${esc(labels(name))}</th><td style="text-align:left">${esc(value)}</td></tr>`).join('');
      return `<details style="margin:10px 0"><summary style="cursor:pointer;font-weight:700">${esc(level)} kg/m³（${fields.length}項目）</summary><div class="table-wrap"><table class="review-table"><tbody>${tr||'<tr><td>入力値なし</td></tr>'}</tbody></table></div></details>`;
    }).join('');
    const levelReview=levelRows?`<section class="review-section"><h3>水準別に残っている入力値（復旧確認用）</h3>${levelRows}</section>`:'';
    body.innerHTML=`<p class="review-meta">試料：${esc(test.sample||'未入力')} ｜ 状態：途中保存 ｜ 保存日時：${esc(new Date(test.draftSavedAt||test.updatedAt||test.createdAt).toLocaleString('ja-JP'))}</p><div class="review-summary"><div><span>状態</span><strong style="color:#9a6700">途中保存</strong></div><div><span>入力済み</span><strong>${meaningfulCount(test.draftFields)}</strong><small>項目</small></div><div><span>操作</span><strong>続き</strong><small>から再開可能</small></div></div><section class="review-section"><h3>現在の入力値</h3><div class="table-wrap"><table class="review-table"><tbody>${rows||'<tr><td>まだ入力値がありません</td></tr>'}</tbody></table></div></section>${levelReview}<div class="review-note">途中保存データです。「続き」から入力を再開し、必要な項目がそろったら通常の「保存」で完成データにします。</div>`;
    dialog.showModal();
  }

  document.addEventListener('click',e=>{
    const review=e.target.closest?.('[data-view-any-test],[data-view-test]');
    if(review){
      const id=review.dataset.viewAnyTest||review.dataset.viewTest;
      const t=testById(id);
      if(t?.draft){
        e.preventDefault();e.stopImmediatePropagation();openDraftReview(t);return;
      }
    }

    const edit=e.target.closest?.('.edit-btn');
    if(!edit)return;
    const attr=[...edit.attributes].find(a=>a.name.startsWith('data-edit-'));
    const id=attr?.value;if(!id)return;
    const t=testById(id);if(!t?.draft)return;
    const cfg=configForType(t.type);if(!cfg)return;
    // 一軸は openEdit 内で同期的に復元（＋試験や水準ボタンからの再開も共通）。
    if(cfg.type==='unconfined-compression')return;
    setTimeout(()=>restoreDraft(t,cfg),0);
  },true);

  // Enterキーで完成保存した場合も、ドラフト完了判定に使う。
  document.addEventListener('keydown',e=>{
    if(e.key!=='Enter'||e.isComposing||e.target?.tagName==='TEXTAREA')return;
    const activeForm=e.target?.closest?.('form');
    const cfg=CONFIGS[activeForm?.id];
    if(cfg?.type==='unconfined-compression'&&e.target?.matches?.('input,select')){
      // iPhone の入力確定は保存ではない。次の入力欄へ移動する。
      e.preventDefault();e.stopImmediatePropagation();
      const inputs=[...activeForm.querySelectorAll('input,select')].filter(el=>!el.disabled&&!el.readOnly&&el.getClientRects().length);
      const index=inputs.indexOf(e.target);
      if(index>=0&&inputs[index+1])inputs[index+1].focus();else e.target.blur();
      return;
    }
    if(cfg&&hasPendingDryMass(activeForm,cfg)){
      e.preventDefault();e.stopImmediatePropagation();saveDraft(activeForm,cfg);return;
    }
    const form=e.target?.closest?.('form');
    if(!form?.dataset?.draftTestId)return;
    if(CONFIGS[form.id])form.dataset.finalSubmitPending='1';
  },true);

  const observer=new MutationObserver(ensureDraftButtons);
  observer.observe(document.documentElement,{childList:true,subtree:true});
  ensureDraftButtons();
})();
