"""Measure where the owner's whole picture sits on v5's head: tilt, scale and the eyes-and-glasses centre.

    measure_whole.py <layers folder of a kitref build> <whole picture>

Matches v5's glasses, eyes and face (levelled) against the picture over rotations and scales (normalised cross-correlation).
Prints the best few as (score, angle in degrees counter-clockwise on screen, scale picture/v5, centre in the picture x, y) and
the centre of the template in v5; these go into hairSheets.whole as angle, scale, centre and to.
"""
import numpy as np, sys
from PIL import Image
from scipy import ndimage as ndi
from scipy.signal import fftconvolve
import lib
L=sys.argv[1].rstrip('/') + '/'  # layers folder of a kitref build
PICTURE=sys.argv[2]
names=['face_base','eye_R_sclera','eye_L_sclera','eye_R_iris','eye_L_iris','eye_R_highlight_main','eye_L_highlight_main','glasses']
img=None
for n in names:
    l=lib.load(L+n+'.png'); img=l if img is None else lib.over(l,img)
a=img[...,3]
# template region: bbox of glasses
g=lib.load(L+'glasses.png')[...,3]
ys,xs=np.nonzero(g>0.3);y0,y1,x0,x1=ys.min(),ys.max(),xs.min(),xs.max()
print('glasses bbox',x0,y0,x1,y1)
lum=lambda im: im[...,:3]@np.array([.299,.587,.114],np.float32)
T=lum(img)[y0:y1,x0:x1]; Tm=(a[y0:y1,x0:x1]>0.5).astype(np.float32)
user=np.asarray(Image.open(PICTURE).convert('RGB'),np.float32)/255
I=lum(user)
ds=1
def small(x,order=1): return ndi.zoom(x,1/ds,order=order)
Is=small(I)
best=[]
def ncc(Ts,Ms,Is):
    n=Ms.sum()
    s1=fftconvolve(Is,Ms[::-1,::-1],'valid');s2=fftconvolve(Is**2,Ms[::-1,::-1],'valid')
    st=fftconvolve(Is,(Ts*Ms)[::-1,::-1],'valid')
    mt=(Ts*Ms).sum()/n;vt=((Ts-mt)**2*Ms).sum()
    num=st-s1*mt
    den=np.sqrt(np.maximum(s2-s1**2/n,1e-6)*vt)
    return num/den
res=[]
for th in np.arange(1.5,3.6,0.25):
    for s in np.arange(0.95,0.976,0.005):
        f=s/ds
        Tr=ndi.rotate(ndi.zoom(T,f,order=1),th,reshape=True,order=1,mode='nearest')
        Mr=ndi.rotate(ndi.zoom(Tm,f,order=1),th,reshape=True,order=1)>0.5
        if Tr.shape[0]>=Is.shape[0]: continue
        R=ncc(Tr,Mr.astype(np.float32),Is)
        j=np.unravel_index(np.argmax(R),R.shape)
        res.append((float(R[j]),float(th),float(s),j[1]*ds+Tr.shape[1]/2,j[0]*ds+Tr.shape[0]/2))
res.sort(reverse=True)
for r in res[:6]: print(r)

print('center T',(x0+x1)/2,(y0+y1)/2)
