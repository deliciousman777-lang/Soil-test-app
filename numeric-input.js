// 全試験共通：数値欄は数字キーボード＋数値以外を除外
(function(){
  const INTEGER_NAMES=[
    /container.*no/i,
    /^pycNo_\d+$/,
    /^waterNo\d+$/,
    /^waterNo_\d+_\d+$/,
    /^cylinderNo$/,
    /^hydrometerNo$/,
    /^moldNo$/,
    /^llN_\d+$/,
    /^llNo_\d+$/,
    /^plNo_\d+$/
  ];

  const MULTI_INTEGER_NAMES=new Set([
    'washContainer2mmRetained',
    'washContainer2mmPassing'
  ]);

  function isIntegerName(name){
    return INTEGER_NAMES.some(re=>re.test(name||''));
  }

  function toHalfWidth(value){
    return String(value??'')
      .replace(/[０-９]/g,ch=>String.fromCharCode(ch.charCodeAt(0)-0xFEE0))
      .replace(/．/g,'.')
      .replace(/[，、]/g,',')
      .replace(/[−ー―]/g,'-')
      .replace(/点/g,'.');
  }

  function sanitizeDecimal(value){
    let s=toHalfWidth(value).replace(/[^0-9.\-]/g,'');
    const neg=s.startsWith('-');
    s=s.replace(/-/g,'');
    const dot=s.indexOf('.');
    if(dot>=0)s=s.slice(0,dot+1)+s.slice(dot+1).replace(/\./g,'');
    return (neg?'-':'')+s;
  }

  function sanitizeInteger(value){
    return toHalfWidth(value).replace(/[^0-9]/g,'');
  }

  function sanitizeMultiInteger(value){
    return toHalfWidth(value)
      .replace(/[\/／・\s]+/g,',')
      .replace(/[^0-9,]/g,'')
      .replace(/,+/g,',')
      .replace(/^,|,$/g,'');
  }

  function modeFor(input){
    const name=input.name||'';
    if(MULTI_INTEGER_NAMES.has(name))return 'multi';
    if(isIntegerName(name))return 'integer';
    if(input.inputMode==='numeric')return 'integer';
    if(input.inputMode==='decimal')return 'decimal';
    if(input.type==='number')return 'decimal';
    return '';
  }

  function configure(input){
    if(!(input instanceof HTMLInputElement))return;
    if(['date','time','datetime-local','checkbox','radio','file','hidden'].includes(input.type))return;
    const mode=modeFor(input);
    if(!mode)return;

    input.dataset.numericOnly='1';
    input.autocomplete='off';
    input.autocapitalize='off';
    input.spellcheck=false;
    input.enterKeyHint=input.enterKeyHint||'next';

    if(mode==='decimal'){
      input.inputMode='decimal';
      input.pattern='[-0-9.]*';
    }else{
      input.inputMode='numeric';
      input.pattern=mode==='multi'?'[0-9,]*':'[0-9]*';
    }
  }

  function sanitize(input){
    if(!(input instanceof HTMLInputElement)||input.dataset.numericOnly!=='1')return;
    const mode=modeFor(input);
    const before=input.value;
    let after=before;
    if(mode==='multi')after=sanitizeMultiInteger(before);
    else if(mode==='integer')after=sanitizeInteger(before);
    else if(mode==='decimal')after=sanitizeDecimal(before);
    if(after!==before){
      const pos=input.selectionStart;
      input.value=after;
      try{input.setSelectionRange(Math.min(pos??after.length,after.length),Math.min(pos??after.length,after.length));}catch{}
    }
  }

  function scan(root=document){
    root.querySelectorAll?.('input').forEach(configure);
  }

  document.addEventListener('input',e=>{
    const input=e.target;
    if(!(input instanceof HTMLInputElement))return;
    configure(input);
    if(e.isComposing)return;
    sanitize(input);
  },true);

  document.addEventListener('compositionend',e=>{
    const input=e.target;
    if(!(input instanceof HTMLInputElement))return;
    configure(input);
    sanitize(input);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  },true);

  document.addEventListener('focusin',e=>{
    if(e.target instanceof HTMLInputElement)configure(e.target);
  },true);

  // 音声入力は field.value を直接書き換えるため、通常の input イベントが発生しない。
  // マイクボタン押下後に値の変化を監視し、変化したら input/change を発火して各試験の自動計算を更新する。
  document.addEventListener('click',e=>{
    const btn=e.target.closest?.('[data-voice]');
    if(!btn)return;
    const form=document.getElementById(btn.dataset.form||'moistureForm');
    const field=form?.elements?.[btn.dataset.voice];
    if(!(field instanceof HTMLInputElement))return;
    const before=field.value;
    let checks=0;
    const timer=setInterval(()=>{
      checks+=1;
      if(field.value!==before){
        field.dispatchEvent(new Event('input',{bubbles:true}));
        field.dispatchEvent(new Event('change',{bubbles:true}));
        clearInterval(timer);
      }else if(checks>=100){
        clearInterval(timer);
      }
    },100);
  },true);

  new MutationObserver(mutations=>{
    mutations.forEach(m=>m.addedNodes.forEach(node=>{
      if(node.nodeType!==1)return;
      if(node.matches?.('input'))configure(node);
      scan(node);
    }));
  }).observe(document.documentElement,{childList:true,subtree:true});

  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>scan());
  else scan();
})();
