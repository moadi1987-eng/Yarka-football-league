// An image is generated locally only while the manager is previewing it.
// Plain WhatsApp URLs cannot carry a local file, so keep a download option.
window.LeagueLineupShare = (() => {
  'use strict';
  const {createElement:h,useState,useEffect,useLayoutEffect,useRef} = window.React;

  function icon(path) {
    return h('svg',{width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
      strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
      h('path',{d:path}));
  }

  function shareableFile(blob,name) {
    try {
      if (!navigator.share || !navigator.canShare) return null;
      const file=new File([blob],name,{type:'image/png'});
      return navigator.canShare({files:[file]}) ? file : null;
    } catch { return null; }
  }

  function Preview({poster,close}) {
    const dialog=useRef(null);
    const [attempt,retry]=useState(0);
    const [image,setImage]=useState(null);
    const [sharing,setSharing]=useState(false);
    const [error,setError]=useState(false);
    const name='yarka-league-'+(poster.draft?'draft-':'')+poster.date+'.png';
    useLayoutEffect(()=>{
      const node=dialog.current;
      node.showModal();
      return ()=>node.close();
    },[]);
    useEffect(()=>{
      let active=true, url;
      const timer=setTimeout(()=>{ active=false; setImage(false); },20000);
      async function prepare() {
        try {
          const blob=await window.LeagueLineupPoster.render(poster);
          if (!active) return;
          if (!blob?.size || blob.type!=='image/png') throw Error('Invalid poster');
          url=URL.createObjectURL(blob);
          setImage({url,file:shareableFile(blob,name)});
        } catch {
          if(active) setImage(false);
        } finally { clearTimeout(timer); }
      }
      prepare();
      return ()=>{
        active=false;
        clearTimeout(timer);
        if(url) URL.revokeObjectURL(url);
      };
    },[poster,attempt,name]);

    // Invoke share synchronously on the second user gesture. An awaited canvas
    // export here would lose transient user activation on some phones.
    async function share() {
      if(sharing || !image?.file)return;
      setSharing(true);
      setError(false);
      try { await navigator.share({files:[image.file]}); }
      catch(e) { if(e?.name!=='AbortError')setError(true); }
      finally { setSharing(false); }
    }

    return h('dialog',{ref:dialog,className:'yls-dialog',dir:'rtl',
      'aria-label':'תצוגה מקדימה של תמונת הקבוצות',
      onCancel:e=>{e.stopPropagation();e.preventDefault();close();}},
      h('div',{className:'yls-top'},
        h('strong',null,poster.draft?'תמונת הקבוצות · טיוטה':'תמונת הקבוצות'),
        h('button',{type:'button','aria-label':'סגירת התצוגה המקדימה',onClick:close},
          icon('M6 6l12 12M18 6L6 18'))),
      image===null ? h('p',{role:'status'},'מכינים את התמונה…') :
      image===false ? h('div',{className:'yls-failed'},
        h('p',{role:'alert'},'לא הצלחנו להכין את התמונה.'),
        h('button',{type:'button',onClick:()=>{setImage(null);retry(n=>n+1);}},'ניסיון נוסף')) :
      h(window.React.Fragment,null,
        h('div',{className:'yls-preview'},
          h('img',{src:image.url,alt:'תצוגה מקדימה של חלוקת הקבוצות לשליחה'})),
        h('div',{className:'yls-bottom'},
          error ? h('p',{role:'alert'},'השיתוף לא הצליח. אפשר להוריד את התמונה ולצרף אותה לקבוצה בוואטסאפ.')
            : h('p',null,image.file
              ? 'בתפריט השיתוף בחרו בוואטסאפ, בחרו את הקבוצה ואשרו את השליחה.'
              : 'הורידו את התמונה וצרפו אותה לקבוצה בוואטסאפ.'),
          h('div',{className:'yls-actions'},
            image.file && h('button',{type:'button',className:'yls-share',onClick:share,disabled:sharing},
              icon('M12 15V3m-5 5 5-5 5 5M5 12H3v9h18v-9h-2'),sharing?'משתפים…':'שיתוף התמונה'),
            h('a',{className:'yls-download',href:image.url,download:name},
              icon('M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5'),'הורדת התמונה')))));
  }

  function Launcher({poster}) {
    const [open,setOpen]=useState(false);
    const snapshot=useRef(poster).current;
    return h(window.React.Fragment,null,
      h('button',{className:'yls-launch',type:'button','aria-haspopup':'dialog',onClick:()=>setOpen(true)},
        icon('M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM3 17l5-5 4 4 4-6 5 6M9 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0'),
        'שיתוף תמונת הקבוצות'),
      open && h(Preview,{poster:snapshot,close:()=>setOpen(false)}));
  }

  // The live game card often receives equivalent objects. A changed snapshot
  // unmounts the preview immediately, even if the old render is still pending.
  return function LeagueLineupShare({poster}) {
    return poster ? h(Launcher,{key:JSON.stringify(poster),poster}) : null;
  };
})();
