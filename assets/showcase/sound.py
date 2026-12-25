import math,os,random,struct,wave
R=48000; N=int(R*11.9); a=[0.0]*N; random.seed(7)
S=lambda f,t:math.sin(2*math.pi*f*t)
def add(at,dur,f):
    s=int(at*R)
    for i in range(int(dur*R)):
        if s+i<N: a[s+i]+=f(i/R)*min(1,(dur-i/R)*200)
def note(n): return 440*2**((n-69)/12)
def pluck(at,n,g=.10,d=.35): add(at,d,lambda t,f=note(n):g*(S(f,t)+.4*S(2*f,t)+.15*S(3*f,t))*math.exp(-t*11)*min(1,t*400))
def kick(at,g=.5): add(at,.25,lambda t:g*math.sin(2*math.pi*(48*t+5.5*(1-math.exp(-t*28))))*math.exp(-t*13))
def hat(at,g=.05): add(at,.05,lambda t:g*random.uniform(-1,1)*math.exp(-t*80))
def clap(at,g=.16): add(at,.14,lambda t:g*random.uniform(-1,1)*math.exp(-t*30))
def tap(at): add(at,.03,lambda t:.25*random.uniform(-1,1)*math.exp(-t*220))
add(.05,.45,lambda t:.12*(t/.45)**2*random.uniform(-1,1))
kick(.5); pluck(.5,76,.12); pluck(1.1,69,.10); pluck(1.6,74,.10)
add(2.1,.9,lambda t:.10*(t/.9)**2*(random.uniform(-1,1)+S(110+330*t*t,t)))
BASS=[45,45,41,41,48,48,43,43,45]
ARP=[(69,72,76,81),(69,72,77,81),(67,72,76,79),(67,71,74,79)]
for b in range(9):
    at=3+b*.5
    kick(at); hat(at+.25,.08); hat(at+.125); hat(at+.375)
    if b%2: clap(at)
    for q in (0,.25,.375): add(at+q,.12,lambda t,f=note(BASS[b]):.20*(S(f,t)+.35*S(2*f,t)+.15*S(3*f,t))*math.exp(-t*9)*min(1,t*300))
    for k in range(4): pluck(at+k*.125,ARP[(b//2)%4][(k*2+b)%4]+(12 if k==3 else 0),.07,.25)
for s,n in ((3,81),(4,84),(5,86),(6,88)):
    tap(s); add(s,.8,lambda t,n=n:.09*(S(note(n),t)+.5*S(note(n+7),t))*math.exp(-t*4))
add(7.75,.35,lambda t:.34*math.sin(2*math.pi*(760*t-800*t*t))*math.exp(-t*9)); tap(7.75)
add(8.45,.16,lambda t:.22*math.sin(2*math.pi*(500*t+2600*t*t))*math.exp(-t*20))
kick(9,.55); clap(9,.1)
for n in (45,57,64,69,73,76): add(9,2.8,lambda t,f=note(n):.05*(S(f,t)+.3*S(2*f,t))*math.exp(-t*1.1)*min(1,t*60))
for s,n in ((9.25,76),(9.5,81),(9.8,73),(9.93,74),(10.5,81),(10.62,85)): pluck(s,n,.14)
add(11.1,.16,lambda t:.22*math.sin(2*math.pi*(700*t+2400*t*t))*math.exp(-t*18)); pluck(11.42,88,.12)
m=max(map(abs,a)); a=[math.tanh(v*1.3) for v in a]; m2=max(map(abs,a)); print("peak",round(m,2),round(m2,2))
w=wave.open(os.environ["OUT"]+"/sound.wav","wb"); w.setnchannels(1); w.setsampwidth(2); w.setframerate(R)
w.writeframes(b"".join(struct.pack("<h",int(v/m2*.85*32000)) for v in a)); w.close()
