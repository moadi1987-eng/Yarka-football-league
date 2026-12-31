// One private inbox per signed-in manager and selected club.
(() => {
  'use strict';
  const titles = { member: 'משתמש חדש באתר', player: 'שחקן חדש בליגה', booking: 'בקשה חדשה לשריון המגרש' };
  const fieldKinds = new Set(['field_request','field_approved','field_rejected']);
  const weekdays = ['יום ראשון','יום שני','יום שלישי','יום רביעי','יום חמישי','יום שישי','שבת'];
  const gameTitles = {
    confirmation_due: 'חסר אישור הגעה מהספסל', attendance_due: 'חסרים סימוני נוכחות במשחק',
    signup: 'הרשמה חדשה למשחק', bench_signup: 'הרשמה חדשה לספסל',
    withdrawal: 'ביטול הרשמה למשחק', bench_withdrawal: 'ביטול הרשמה לספסל',
    opening: '⚽ ההרשמה נפתחה', promotion: '⚽ שחקן עלה מהספסל', replacement: '⚽ ביטול הרשמה וכניסת מחליף'
  };

  function describe(row) {
    if (fieldKinds.has(row.kind)) {
      // An owner can open a request someone has already handled. Show its current outcome.
      const status = row.status || row.kind.slice(6);
      const decided = status === 'approved' || status === 'rejected';
      const title = status === 'approved' ? 'בקשת השריון אושרה' :
        status === 'rejected' ? 'בקשת השריון נדחתה' : 'בקשת שריון חדשה';
      const date = row.game_date ? row.game_date.split('-').reverse().join('/') :
        weekdays[row.weekday] && 'כל ' + weekdays[row.weekday];
      const range = row.start_time && row.end_time && '\u2066'+row.start_time.slice(0,5)+'–'+row.end_time.slice(0,5)+'\u2069';
      return { ...row, read: !!row.read_at, title, body:[row.name,date,range].filter(Boolean).join(' · '),
        fieldAction:decided?'לצפייה בהחלטה':'לבדיקת הבקשה' };
    }
    if (row.kind === 'promotion_test') {
      return { ...describe({ ...row, kind: 'promotion', status: 'pending', name: 'דני ביטל ואורי עלה מהספסל' }),
        test: true, title: '⚽ בדיקת החלפה מהספסל' };
    }
    if (row.kind === 'opening_test') {
      return { ...describe({ ...row, kind: 'opening' }), test: true, title: '⚽ בדיקת התראה לפתיחת ההרשמה' };
    }
    const when = row.game_date && row.game_date.split('-').slice(1).reverse().join('/');
    const confirmed = (row.kind === 'promotion' || row.kind === 'replacement') && row.status === 'confirmed';
    const title = confirmed ? '✓ המחליף אישר הגעה' : gameTitles[row.kind] || titles[row.kind];
    const info = gameTitles[row.kind] ? [when, row.start_time?.slice(0,5)]
      : row.status === 'pending' ? ['ממתין לאישור'] : [];
    return { ...row, read: !!row.read_at, title, body: [row.name,...info].filter(Boolean).join(' · ') };
  }

  window.LeagueAdminAlerts = function LeagueAdminAlerts(props) {
    const club = window.LeagueClub?.current()?.id ?? 1;
    // Switching context must clear all items and pending popups immediately,
    // even when the next request is slow or the device is offline.
    return window.React.createElement(Inbox, {...props,club,key:props.userId+':'+club});
  };

  function Inbox({db, userId, club, onOpen, showToast, onFieldChange}) {
    const { createElement: h, useState, useEffect, useRef } = window.React;
    const [openTest] = useState(()=>new URLSearchParams(location.search).get('pushTest')==='1' && !window.LeagueAlertId());
    const [items, setItems] = useState([]);
    const [queue, setQueue] = useState([]);
    const [pushState, setPushState] = useState('busy');
    const [loading,setLoading] = useState(true);
    const [error,setError] = useState(false);
    const refresh = useRef(null);
    const open = useRef(null);
    const acknowledgements = useRef(new Set());

    async function read(list) {
      const ids = list.filter(item=>!item.read).map(item=>item.id);
      if (!ids.length) return;
      ids.forEach(id=>acknowledgements.current.add(id));
      setItems(old=>old.map(a=>ids.includes(a.id)?{...a, read:true}:a));
      setQueue(old=>old.filter(a=>!ids.includes(a.id)));
      try {
        const {error} = await db.rpc('admin_alerts_read',{p_ids:ids});
        if (error) throw error;
      } catch {
        ids.forEach(id=>acknowledgements.current.delete(id));
        showToast('לא ניתן לסמן את ההתראה כנקראה','error');
        refresh.current?.();
      }
    }
    open.current = item => {
      setQueue(old=>old.filter(a=>a.id!==item.id));
      read([item]);
      onOpen(item);
    };

    useEffect(()=>{
      let live = true, running = false, again = false, first = true;
      // Preserve the original seen list for the existing league.
      const key = 'league-alerts-seen:'+userId+(club===1?'':':'+club);
      let seen = new Set();
      try { seen = new Set(JSON.parse(localStorage.getItem(key)||'[]')); } catch {}
      let requested = window.LeagueAlertId();
      let fieldSnapshot = '';
      async function sync(){
        if (!live) return;
        if (running) { again = true; return; }
        running = true;
        try {
          const {data,error} = await db.rpc('admin_recent_alerts');
          if (!live) return;
          if (error) throw error;
          const rows = (data||[]).map(describe).map(item=>acknowledgements.current.has(item.id)?{...item,read:true}:item);
          let selected = requested && rows.find(item=>item.id===requested);
          if (requested && !selected) {
            const extra=await db.rpc('admin_recent_alerts',{p_id:requested});
            if (!live) return;
            if (extra.error) throw extra.error;
            if (extra.data?.length) selected = describe(extra.data[0]);
          }
          const unread = new Map(rows.filter(r=>!r.read).map(r=>[r.id,r]));
          const snapshot = rows.filter(r=>r.fieldAction).map(r=>r.id+':'+r.status).join(',');
          if(snapshot!==fieldSnapshot){
            fieldSnapshot=snapshot;
            onFieldChange?.();
          }
          const recent = rows.filter(r=>!r.read && !seen.has(r.id) && r.id!==requested);
          seen = new Set(rows.map(r=>r.id));
          try {localStorage.setItem(key, JSON.stringify([...seen]));} catch {}
          setItems(rows);
          // Catch up with one popup after an absence, keep all others in the bell.
          const incoming = first ? (requested ? [] : recent.slice(0,1)) : recent.reverse();
          // A substitute may decline while the original popup is still visible.
          setQueue(old=>old.map(a=>unread.get(a.id)).filter(Boolean).concat(incoming));
          first = false;
          setError(false);
          if (requested) {
            const url = new URL(location.href);
            url.searchParams.delete('alert');
            history.replaceState(history.state,'',url);
            requested = null;
            if (selected) open.current(selected);
            else showToast('ההתראה כבר לא זמינה');
          }
        } catch { if(live)setError(true); }
        finally {
          running=false;
          if (live) setLoading(false);
          if (again && live) { again=false; sync(); }
        }
      }
      refresh.current=sync;
      window.LeaguePush.status(db).then(state=>{if(live)setPushState(state);});
      const channel = db.channel('admin-inbox-'+userId+'-'+club)
        .on('postgres_changes',{event:'*',schema:'public',table:'admin_alerts',filter:'club_id=eq.'+club},sync)
        .subscribe(status=>{if(status==='SUBSCRIBED')sync();});
      sync();
      const resume=()=>{if(!document.hidden)sync();};
      const timer=setInterval(resume,30000);
      document.addEventListener('visibilitychange',resume);
      window.addEventListener('online',resume);
      window.addEventListener('focus',resume);
      window.addEventListener('league-field-decided',sync);
      return ()=>{
        live=false;refresh.current=null;
        db.removeChannel(channel);
        clearInterval(timer);
        document.removeEventListener('visibilitychange',resume);
        window.removeEventListener('online',resume);
        window.removeEventListener('focus',resume);
        window.removeEventListener('league-field-decided',sync);
      };
    },[db,userId,club,onFieldChange]);

    function toggle(){
      if(pushState==='busy')return;
      setPushState('busy');
      window.LeaguePush.toggle(db,pushState).then(setPushState,()=>setPushState('error'));
    }
    const deviceTest = window.LeaguePushTest && h(window.LeaguePushTest,{db,onEnabled:()=>setPushState('on')});
    return h(window.LeagueAlertsUI, {items,latest:queue[0],pushState,loading,error,deviceTest,openTest,
      onOpen:item=>open.current(item),onReadAll:()=>read(items),onDismiss:()=>setQueue(old=>old.slice(1)),
      onTogglePush:toggle,onRetry:()=>refresh.current?.()});
  }
  window.LeagueAlertId=()=>{
    const id=new URLSearchParams(location.search).get('alert');
    return /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id||'') ? id : null;
  };
})();
