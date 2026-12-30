// A player supplies the registered phone. Manager access also requires the server allowlist.
(() => {
  'use strict';
  const {createElement:h,useState,useEffect,useRef}=window.React;
  // Older WhatsApp invitations still open the profile, without retaining the retired credential.
  if(location.hash.startsWith('#code='))history.replaceState(history.state,'',location.pathname+location.search);
  const action=(text,click)=>h('button',{type:'button',onClick:click,className:'league-muted'},text);

  // Both the profile editor and the review queue submit the revision the person saw.
  window.LeagueSaveReport=async function(db,params,game,stats) {
    const fail=(code,message)=>Object.assign(new Error(message),{code});
    let timer;
    try {
      const checked=params.p_admin && window.LeagueReportAudit;
      if(params.p_admin && !checked && document.querySelector('script[src="/report-audit.js"]'))
        throw fail('audit','בדיקת הדיווחים לא נטענה. רעננו את העמוד.');
      const args=checked?await checked.prepare(db,params.p_player,game,stats):
        {...params,p_game:game.game_id,p_revision:game.report?.revision??0,p_stats:stats};
      const response=await Promise.race([
        db.rpc(checked?'admin_checked_report':'league_save_report',args),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error()),15000);})
      ]);
      const {error,data}=response;
      if(error?.code==='42501')throw fail('42501','אין הרשאה לעדכן את הדיווח הזה.');
      if(error?.code==='40001')throw fail('40001','הדיווח השתנה. יש לבדוק את הנתונים החדשים לפני האישור או השמירה.');
      if(error?.code==='P2401')throw fail('P2401','אפשר לדווח משריקת הפתיחה.');
      if(error?.code==='P2402')throw fail('P2402','חלפו 24 שעות מסיום המשחק. הדיווח נסגר.');
      if(error?.code==='P2502')throw fail('P2502','לפני האישור יש לשייך את השחקן לקבוצה במסך דיווחי משחק לאישור.');
      if(error?.code==='22023')throw fail('22023','לא ניתן לשמור. בדקו את הנוכחות ואת נתוני המשחק.');
      if(error||data?.id!==params.p_player)throw new Error();
      return data;
    } catch(error) {
      if(['audit','cancelled','40001','22023','42501','P2401','P2402','P2502'].includes(error?.code))throw error;
      throw fail('network','לא התקבל אישור שמירה. רעננו את הדיווחים ובדקו את הנתונים.');
    } finally { clearTimeout(timer); }
  };

  window.LeagueProfilePanel=function LeagueProfilePanel({db,id,isAdmin,phone,onChange,onBack,onGame,onRate,onSignOut,showToast}){
    const [reportGame]=useState(()=>{
      if(isAdmin || !window.location?.search)return null;
      const params=new URLSearchParams(window.location.search);
      const target=params.get('report');
      return params.get('profile')==='1' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(target||'')
        ?target.toLowerCase():null;
    });
    const [profile,setProfile]=useState(null);
    const [mode,setMode]=useState('loading');
    const [rev,retry]=useState(0);
    const generation=useRef(0);
    const saving=useRef(false);
    const params={p_player:id,p_admin:!!isAdmin,p_access:isAdmin?null:phone};
    useEffect(()=>{
      let active=true, reportWindows=[], kickoffTimer;
      setMode('loading');
      async function load(background=false){
        if(saving.current)return;
        const seq=++generation.current;
        try{
          const {data,error}=await db.rpc('league_profile',params);
          if(!active||seq!==generation.current)return;
          if(error||!data||data.id!==id)throw error;
          // The server grants reporting access. Recheck at kickoff even when
          // the profile was opened earlier or the phone clock is inaccurate.
          const received=Date.now();
          reportWindows=(data.history||[]).filter(g=>['registered','waiting','present','absent'].includes(g.state))
            .map(g=>{
              const offset=received-Date.parse(g.report_server_now);
              return [Date.parse(g.report_opens_at)+offset,Date.parse(g.report_closes_at)+offset];
            });
          clearTimeout(kickoffTimer);
          const next=Math.min(...reportWindows.map(([start])=>start).filter(start=>start>received));
          if(Number.isFinite(next))kickoffTimer=setTimeout(()=>{
            if(!document.hidden)load(true);
          },Math.min(2147483647,next-received));
          setProfile(data);setMode('ready');
        }catch(e){
          if(!active||seq!==generation.current)return;
          if(background&&e?.code!=='42501')return;
          setMode(e?.code==='42501'?'denied':'failed');
        }
      }
      load();
      const refresh=()=>{if(!document.hidden)load(!isAdmin)};
      window.addEventListener('focus',refresh);
      document.addEventListener('visibilitychange',refresh);
      const timer=setInterval(()=>{
        const now=Date.now();
        if(!document.hidden&&(isAdmin||reportWindows.some(([start,end])=>start<=now&&now<end)))load(true);
      },60000);
      return ()=>{
        active=false;clearInterval(timer);clearTimeout(kickoffTimer);window.removeEventListener('focus',refresh);
        document.removeEventListener('visibilitychange',refresh);
      };
    },[id,isAdmin,phone,rev,db]);
    async function saveReport(game,stats) {
      if(saving.current)throw Error('שמירה נוספת מתבצעת כרגע.');
      generation.current++;
      saving.current=true;
      try {
        const next=await window.LeagueSaveReport(db,params,game,stats);
        setProfile(next);onChange?.(next);
        showToast?.(isAdmin?'הדיווח אושר':game.state==='present'?'הדיווח נשמר ונשלח לאישור המנהל':
          'הנוכחות סומנה והדיווח נשלח לאישור המנהל');
        return true;
      } catch(error) {
        if(error.code==='42501')setMode('denied');
        if(['40001','22023','P2401','P2402','P2502'].includes(error.code)){
          showToast?.(error.message,'error');
          retry(n=>n+1);
        }
        throw error;
      } finally {saving.current=false;}
    }
    async function teammateRequest(name,extra={}) {
      let timer;
      try{
        const {data,error}=await Promise.race([
          db.rpc(name,{p_player:id,p_access:phone,...extra}),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error()),15000);})
        ]);
        if(error)throw error;
        return data;
      }finally{clearTimeout(timer)}
    }
    async function preferences(selected,previous) {
      const data=selected===undefined ? await teammateRequest('league_teammate_preferences')
        : await teammateRequest('league_save_teammate_preferences',{p_selected:selected,p_previous:previous});
      if(!Array.isArray(data?.choices)||!Array.isArray(data.selected))throw new Error();
      const choices=data.choices.filter(p=>p.id!==id);
      if(data.selected.length>3 || new Set(data.selected).size!==data.selected.length ||
        data.selected.some(key=>!choices.some(p=>p.id===key)))throw new Error();
      return {choices,selected:data.selected};
    }
    async function preferenceMatch() {
      const game=await teammateRequest('league_teammate_match');
      if(game===null)return null;
      if(!Array.isArray(game?.players)||!game.start_time||
        !Number.isFinite(Date.parse(game.game_date+'T12:00:00Z')))throw new Error();
      return {...game,players:game.players.filter(p=>p.id!==id)};
    }
    async function save(patch) {
      if(saving.current)throw Error('שמירה נוספת מתבצעת כרגע.');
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
        h(window.LeaguePlayerProfile,{profile,isAdmin,onBack,onRate,onGame,showToast,onSave:save,onSaveReport:saveReport,
          reportGame,reportReminder:!isAdmin && profile.id===id && phone && window.LeagueReportReminder
            ? h(window.LeagueReportReminder,{db,phone}) : null,
          onPreferences:!isAdmin&&profile.id===id&&phone?preferences:null,
          onPreferenceMatch:!isAdmin&&profile.id===id&&phone?preferenceMatch:null}),
      !isAdmin&&action('החלפת שחקן',onSignOut));
  };
})();
