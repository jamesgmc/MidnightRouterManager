// Seeded landscape so the same ridge lines survive a window resize.
function paintSky() {
  const canvas = document.querySelector('#sky');
  if (!canvas.clientWidth) return;
  const ctx = canvas.getContext('2d');
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const scale = Math.min(2, devicePixelRatio);
  canvas.width = width * scale;
  canvas.height = height * scale;
  ctx.scale(scale, scale);
  let seed = 4242;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const x = width * .265;
  const y = height * .31;
  const r = Math.min(width * .076, height * .115);
  function circle(cx, cy, radius, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  function glow(cx, cy, size, color) {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, size);
    g.addColorStop(0, color);
    g.addColorStop(1, 'transparent');
    circle(cx, cy, size, g);
  }
  const sky = ctx.createLinearGradient(0, 0, 0, height * .77);
  ['#050d21','#0b1d40','#174168','#35929c','#91dfce'].forEach((c,i) => sky.addColorStop(i/4,c));
  ctx.fillStyle = sky;
  ctx.fillRect(0,0,width,height);
  for (let i=0; i<width*.66; i++) {
    const sx = rand()*width, sy = rand()*height*.59;
    const size = rand()**5 * 1.25 + .25;
    circle(sx,sy,size,'rgba(206,246,255,'+(.2+rand()*.65)+')');
    if (size > 1.37) glow(sx,sy,7,'#b2ebff88');
  }
  glow(x,y,r*4,'#64f5ec99');
  glow(x,y,r*1.7,'#bfffff99');
  circle(x,y,r,'#d5fff4');
  ctx.save();
  ctx.clip();
  for(let i=0;i<350;i++) circle(x+(rand()-.5)*2*r,y+(rand()-.5)*2*r,rand()*r*.18,'#71c6ca0b');
  ctx.restore();
  function pine(px, py, h) {
    ctx.beginPath();
    ctx.moveTo(px,py-h);
    for(const side of [1,-1]) {
      for(let j=1; j<=7; j++) {
        const w = side*h*j*(.019+rand()*.009);
        const base = py-h+j*h*.136;
        ctx.lineTo(px+w,base);
        ctx.lineTo(px+w*.36,base-h*.033);
      }
      ctx.lineTo(px,py);
      ctx.moveTo(px,py-h);
    }
    ctx.fill();
    ctx.fillRect(px-h*.017,py-h*.3,h*.034,h*.34);
  }
  function ridge(level, amp, color, trees, offset) {
    let n=0;
    ctx.fillStyle = color;
    for(let i=0;i<width+2;i++) {
      n = n*.983+(rand()-.5)*amp*.044;
      const t = i/width;
      const top = height*level+amp*(Math.sin(t*11+offset)*.55+Math.sin(t*28+offset)*.17+
        Math.sin(t*65+offset)*.047) + n;
      ctx.fillRect(i,top,1.2,height-top);
      if(trees && rand()<.32) pine(i,top+2,trees*(rand()**2+.12));
    }
  }
  ridge(.545,height*.088,'#30728a',0,4.2);
  ridge(.615,height*.12,'#225574',0,5.5);
  ridge(.65,height*.095,'#153d5b',height*.016,4.9);
  ridge(.72,height*.116,'#0e2c46',height*.047,4.1);
  ridge(.82,height*.14,'#081d34',height*.105,5.1);
  ridge(.93,height*.15,'#051224',height*.21,4.4);
  const shade = ctx.createLinearGradient(0,0,width,0);
  shade.addColorStop(0,'#06112022');
  shade.addColorStop(.33,'#06112000');
  shade.addColorStop(.76,'#07111fee');
  shade.addColorStop(1,'#07111f');
  ctx.fillStyle = shade;
  ctx.fillRect(0,0,width,height);
}
paintSky();
window.addEventListener('resize',paintSky);
