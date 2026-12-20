// Only the player device or an allowlisted manager can fetch a private card.
(() => {
  'use strict';
  const {createElement:h,useState,useEffect,useRef}=window.React;
  const codeLink=/^#code=([0-9]{8})$/.exec(location.hash);
  let suggestedCode=codeLink?.[1]||'';
  if(codeLink)history.replaceState(history.state,'',location.pathname+location.search);
  const action=(text,click,busy,cls='league-muted')=>h('button',{type:'button',onClick:click,disabled:busy,className:cls},text);

  window.LeagueUnlock=function LeagueUnlock({db,phone,identity,onSuccess}){
    const [value,setValue]=useState(suggestedCode);
    const [busy,setBusy]=useState(false);
    const [sent,setSent]=useState(false);
    const [error,setError]=useState('');
    const live=useRef(true);
    useEffect(()=>{suggestedCode='';live.current=true;return ()=>{live.current=false}},[]);
    async function submit(event){
      event.preventDefault();
      if(busy||!/^\d{8}$/.test(value))return;
      if(!/^\d{9,15}$/.test(phone)){setError('יש לחזור ולהזין מספר טלפון תקין.');return;}
      setBusy(true);setError('');
      try {
        const {data,error}=await db.rpc('league_redeem_code',{p_phone:phone,p_code:value});
        if(error)throw error;
        if(!live.current)return;
        if(!data){setError('הקוד לא תקין או פג תוקף. בדקו שהמספר והקוד תואמים או בקשו קוד חדש.');return;}
        identity.save(phone);identity.authorize(phone,data);
        onSuccess();
      } catch {setError('לא הצלחנו לאמת את הקוד. נסו שוב.')}
      finally {if(live.current)setBusy(false)}
    }
    async function request(){
      if(sent||busy)return;
      setBusy(true);setError('');
      try{
        const {error}=await db.rpc('league_request_code',{p_phone:phone});
        if(error)throw error;
        setSent(true);
      } catch {setError('שליחת הבקשה נכשלה. נסו שוב.')}
      finally {setBusy(false)}
    }
    return h('form',{className:'league-offer yfl-unlock',onSubmit:submit},
      h('strong',null,'קוד כניסה אישי'),
      h('p',null,'כדי להגן על הפרופיל והדירוגים שלך, צריך לאמת את המכשיר פעם אחת. המנהל ישלח לך קוד בוואטסאפ.'),
      h('label',null,'קוד בן 8 ספרות',
        h('input',{type:'text',inputMode:'numeric',maxLength:8,autoComplete:'one-time-code',dir:'ltr',
          placeholder:'00000000',value,onChange:e=>setValue(e.target.value.replace(/\D/g,'').slice(0,8))})),
      h('button',{type:'submit',className:'league-button',disabled:busy||value.length!==8},'אימות הקוד'),
      sent?h('p',{role:'status'},'הבקשה מופיעה אצל המנהל. אפשר לחזור לכאן כשיתקבל הקוד.'):
        action('בקשת קוד מהמנהל',request,busy),
      error&&h('p',{role:'alert'},error));
  };

  function CodeDialog({db,id,onClose,onChange}){
    const ref=useRef(null);
    const [code,setCode]=useState(null);
    const [failed,setFailed]=useState(false);
    useEffect(()=>{
      let live=true;
      ref.current.showModal();
      async function create(){
        try{
          const {data,error}=await db.rpc('admin_profile_code',{p_player:id});
          if(error||!data?.code)throw error;
          if(live){setCode(data);onChange?.()}
        }catch{if(live)setFailed(true)}
      }
      create();
      return ()=>{live=false};
    },[db,id]);
    const number=/^(?:0|\+?972)(5\d{8})$/.exec((code?.phone||'').replace(/[ ()-]/g,''));
    const url=code&&number&&'https://api.whatsapp.com/send/?phone=972'+number[1]+'&text='+encodeURIComponent(
      '⚽ *ירכא ליג*\nקוד הכניסה האישי שלך הוא '+code.code+'\nהקוד תקף ל־24 שעות ולשימוש אחד. אין להעביר אותו לאחרים.\n'+location.origin+'/?profile=1#code='+code.code);
    return h('dialog',{ref,className:'yfl-code-dialog',dir:'rtl',onCancel:onClose,'aria-label':'קוד כניסה אישי'},
      h('strong',null,'קוד כניסה אישי'),
      failed?h('p',{role:'alert'},'יצירת הקוד נכשלה. בדקו שהשחקן מאושר ונסו שוב.'):
      !code?h('p',{role:'status'},'מכין קוד…'):h(window.React.Fragment,null,
        h('p',null,code.full_name,' · ',h('bdi',{dir:'ltr'},code.phone)),
        h('bdi',{dir:'ltr',className:'yfl-pin'},code.code),
        h('p',null,'הקוד תקף ל־24 שעות ולשימוש אחד. יצירת קוד חדש תבטל את הקוד הזה.'),
        url?h('a',{className:'league-button','data-code-draft':true,href:url,target:'_blank',rel:'noopener noreferrer'},'שליחת הקוד בוואטסאפ אישי'):
          h('p',{role:'alert'},'יש לעדכן מספר נייד ישראלי תקין כדי לשלוח בוואטסאפ.')),
      action('סגירה',onClose,false));
  }

  window.LeagueProfilePanel=function LeagueProfilePanel({db,id,isAdmin,phone,identity,onChange,onBack,onGame,onRate,onSignOut,showToast}){
    const [profile,setProfile]=useState(null);
    const [mode,setMode]=useState('loading');
    const [rev,retry]=useState(0);
    const [showCode,issue]=useState(false);
    const generation=useRef(0);
    const saving=useRef(false);
    const access=isAdmin?null:identity.device(phone);
    const params={p_player:id,p_admin:!!isAdmin,p_access:access};
    useEffect(()=>{
      let active=true;
      setMode('loading');
      async function load(){
        if(saving.current)return;
        const seq=++generation.current;
        if(!isAdmin&&!access){setMode('unlock');return}
        try{
          const {data,error}=await db.rpc('league_profile',params);
          if(!active||seq!==generation.current)return;
          if(error||!data||data.id!==id)throw error;
          setProfile(data);setMode('ready');
        }catch(e){
          if(!active||seq!==generation.current)return;
          if(!isAdmin&&e?.code==='42501'){identity.revoke();setMode('unlock')}
          else setMode('failed');
        }
      }
      load();
      const refresh=()=>{if(!document.hidden)load()};
      window.addEventListener('focus',refresh);
      const timer=isAdmin?setInterval(refresh,60000):null;
      return ()=>{active=false;clearInterval(timer);window.removeEventListener('focus',refresh)};
    },[id,isAdmin,access,rev,db]);
    async function save(patch) {
      generation.current++;
      saving.current=true;
      try{
      const {data,error}=await db.rpc('league_save_profile',{...params,p_patch:patch});
      if(error?.code==='42501'&&!isAdmin){identity.revoke();setMode('unlock');throw Error('נדרש אימות מחדש')}
      if(error?.code==='23505')throw Error('מספר הטלפון משויך לשחקן אחר.');
      if(error||!data||data.id!==id)throw Error('שמירת הפרופיל נכשלה. בדקו את הפרטים ונסו שוב.');
      setProfile(data);onChange?.(data);return true;
      }finally{saving.current=false}
    }
    const again=()=>retry(n=>n+1);
    return h('div',{className:'yfl-private'},
      mode!=='ready'&&action('← חזרה',onBack,false),
      mode==='loading'?h('p',{role:'status'},'טוען פרופיל…'):
      mode==='failed'?h('div',{role:'alert'},'לא הצלחנו לטעון את הפרופיל.',action('נסו שוב',again,false)):
      mode==='unlock'?h(window.LeagueUnlock,{db,phone,identity,onSuccess:again}):
        h(window.LeaguePlayerProfile,{profile,isAdmin,onBack,onRate,onGame,showToast,onSave:save,onAccessCode:isAdmin?()=>issue(true):null}),
      !isAdmin&&action('החלפת שחקן',onSignOut,false),
      showCode&&isAdmin&&h(CodeDialog,{db,id,onClose:()=>issue(false),onChange}));
  };
})();
