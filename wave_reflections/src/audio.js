// A quiet synthesizer. No audio context is created until a user gesture.
export class Sound {
  enabled=true;
  arm() {
    if(!this.enabled || !window.AudioContext)return;
    if(this.ctx){if(this.ctx.state==='suspended')this.ctx.resume();return;}
    const ctx=this.ctx=new AudioContext();
    this.master=ctx.createGain();this.master.gain.value=.28;
    this.master.connect(ctx.destination);
    this.filter=ctx.createBiquadFilter();this.filter.type='lowpass';this.filter.frequency.value=320;
    this.filter.connect(this.master);
    for(const hz of [55,82.41,110.12,164.81,220,247.4]){
      const osc=ctx.createOscillator(), gain=ctx.createGain(), lfo=ctx.createOscillator(), depth=ctx.createGain();
      osc.frequency.value=hz;gain.gain.value=.032;
      lfo.frequency.value=.037+hz*.00016;depth.gain.value=.023;
      lfo.connect(depth).connect(gain.gain);
      osc.connect(gain).connect(this.filter);lfo.start();osc.start();
    }
  }
  toggle(){
    this.enabled=!this.enabled;
    this.arm();
    if(this.ctx)this.master.gain.setTargetAtTime(this.enabled?.28:0,this.ctx.currentTime,.04);
  }
  tone(f,end,duration,volume=.18,delay=0) {
    if(!this.enabled||!this.ctx)return;
    const ctx=this.ctx,t=ctx.currentTime+delay,osc=ctx.createOscillator(),g=ctx.createGain();
    osc.frequency.setValueAtTime(f,t);osc.frequency.exponentialRampToValueAtTime(end,t+duration);
    g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(volume,t+.022);
    g.gain.exponentialRampToValueAtTime(.0001,t+duration);
    osc.connect(g).connect(this.master);osc.start(t);osc.stop(t+duration+.01);
  }
  pulse(){this.tone(620,84,1.12,.34);this.tone(1250,164,1.63,.15);}
  link(){[329.63,493.88,659.25,987.77].forEach((f,i)=>this.tone(f,f,1.55,.18,.12*i));}
  hop(){this.tone(50,381,3.5,.46);this.tone(89,980,3.9,.16);this.tone(290,54,1.22,.39,2.96);}
}
