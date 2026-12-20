// A player supplies the registered phone. Manager access also requires the server allowlist.
(() => {
  'use strict';
  const {createElement:h,useState,useEffect,useRef}=window.React;
  // Older WhatsApp invitations still open the profile, without retaining the retired credential.
  if(location.hash.startsWith('#code='))history.replaceState(history.state,'',location.pathname+location.search);
  const action=(text,click)=>h('button',{type:'button',onClick:click,className:'league-muted'},text);

  window.LeagueProfilePanel=function LeagueProfilePanel({db,id,isAdmin,phone,onChange,onBack,onGame,onRate,onSignOut,showToast}){
    const [profile,setProfile]=useState(null);
    const [mode,setMode]=useState('loading');
    const [rev,retry]=useState(0);
    const generation=useRef(0);
    const saving=useRef(false);
    const params={p_player:id,p_admin:!!isAdmin,p_access:isAdmin?null:phone};
    useEffect(()=>{
      let active=true;
      setMode('loading');
      async function load(){
        if(saving.current)return;
        const seq=++generation.current;
        try{
          const {data,error}=await db.rpc('league_profile',params);
          if(!active||seq!==generation.current)return;
          if(error||!data||data.id!==id)throw error;
          setProfile(data);setMode('ready');
        }catch(e){
          if(!active||seq!==generation.current)return;
          setMode(e?.code==='42501'?'denied':'failed');
        }
      }
      load();
      const refresh=()=>{if(!document.hidden)load()};
      window.addEventListener('focus',refresh);
      const timer=isAdmin?setInterval(refresh,60000):null;
      return ()=>{active=false;clearInterval(timer);window.removeEventListener('focus',refresh)};
    },[id,isAdmin,phone,rev,db]);
    async function save(patch) {
      generation.current++;
      saving.current=true;
      try{
        const {data,error}=await db.rpc('league_save_profile',{...params,p_patch:patch});
        if(error?.code==='42501'){setMode('denied');throw Error('אין הרשאה לפרופיל הזה.')}
        if(error?.code==='23505')throw Error('מספר הטלפון משויך לשחקן אחר.');
        if(error||!data||data.id!==id)throw Error('שמירת הפרופיל נכשלה. בדקו את הפרטים ונסו שוב.');
        setProfile(data);onChange?.(data);return true;
      }finally{saving.current=false}
    }
    return h('div',{className:'yfl-private'},
      mode!=='ready'&&action('← חזרה',onBack),
      mode==='loading'?h('p',{role:'status'},'טוען פרופיל…'):
      mode==='denied'?h('p',{role:'alert'},isAdmin?'אין הרשאה לפרופיל הזה.':'יש להיכנס עם מספר הטלפון של שחקן מאושר.'):
      mode==='failed'?h('div',{role:'alert'},'לא הצלחנו לטעון את הפרופיל.',action('נסו שוב',()=>retry(n=>n+1))):
        h(window.LeaguePlayerProfile,{profile,isAdmin,onBack,onRate,onGame,showToast,onSave:save}),
      !isAdmin&&action('החלפת שחקן',onSignOut));
  };
})();
