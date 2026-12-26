import os, sys, zlib, base64, time, termios, tty, select
fd = os.open("/dev/tty", os.O_RDWR)
old = termios.tcgetattr(fd); tty.setraw(fd)
out = []
def w(s): os.write(fd, s.encode() if isinstance(s, str) else s)
def reply(want, t=3.0):
    buf=b""; end=time.time()+t
    while time.time()<end:
        r,_,_=select.select([fd],[],[],0.05)
        if r:
            buf+=os.read(fd,4096)
            if want.encode() in buf and b"\x1b\\" in buf.split(want.encode(),1)[1]: break
    return buf.replace(b"\x1b",b"^").decode("latin1")
def send(ctrl, payload=b""):
    b64=base64.b64encode(payload); first=True
    if not b64: w(f"\x1b_G{ctrl}\x1b\\"); return
    for i in range(0,len(b64),4096):
        chunk=b64[i:i+4096]; more=1 if i+4096<len(b64) else 0
        w(("\x1b_G"+(ctrl+"," if first else "")+f"m={more};").encode()+chunk+b"\x1b\\"); first=False
W,H=400,4000
rows=bytearray()
for y in range(H):
    c=(y*255//H)
    rows+=bytes([c,255-c,(y//100)%2*255,255])*W
data=zlib.compress(bytes(rows),1)
w("\x1b[?1049h\x1b[H\x1b[2J")
t0=time.time(); send(f"a=t,f=32,o=z,s={W},v={H},i=31,q=0", data); r1=reply("i=31;"); t1=time.time()
send("a=p,i=31,p=1,x=0,y=0,w=400,h=300,C=1,q=0"); r2=reply("i=31,p=1;"); t2=time.time()
send("a=p,i=31,p=1,x=0,y=2000,w=400,h=300,C=1,q=0"); r3=reply("i=31,p=1;"); t3=time.time()
patch=zlib.compress(bytes([255,0,255,255])*(400*50),1)
send(f"a=f,i=31,r=1,X=1,f=32,o=z,x=0,y=2100,s=400,v=50,q=0", patch); r4=reply("i=31;"); t4=time.time()
time.sleep(0.3)
w("\x1b_Ga=d,d=A,q=2\x1b\\\x1b[?1049l")
termios.tcsetattr(fd, termios.TCSANOW, old)
res=f"""upload 400x4000 ({len(data)} B zlib): {1000*(t1-t0):.1f} ms reply={r1!r}
place crop y=0: {1000*(t2-t1):.1f} ms reply={r2!r}
re-place crop y=2000: {1000*(t3-t2):.1f} ms reply={r3!r}
frame edit 400x50 at y=2100: {1000*(t4-t3):.1f} ms reply={r4!r}
"""
open(sys.argv[1],"w").write(res)
