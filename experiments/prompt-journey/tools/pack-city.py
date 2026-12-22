"""Pack Science Park (3DBAG LoD2.2 + BGT) into one compact base64 blob for the app.
Units: metres, centred on (CX,CY); x east, z south (three.js), y up."""
import json,base64,numpy as np,mapbox_earcut as ec,sys
from shapely.geometry import shape,Point,Polygon,box,LineString
from shapely.ops import unary_union
CX,CY,R=125400,485530,430
disc=Point(CX,CY).buffer(R,64)
F=json.load(open('bag.json'))
TOWER,OFFICE='0363100012243277','0363100012122358'
def tri(poly2):  # list of rings (n,2)
    v=np.concatenate(poly2).astype(np.float64);ends=np.cumsum([len(r) for r in poly2]).astype(np.uint32)
    return v,ec.triangulate_float64(v,ends)
def surf(rings):
    p=rings[0];n=np.zeros(3)
    for a,b in zip(p,np.roll(p,-1,0)): n+=np.cross(a-p[0],b-p[0])
    l=np.linalg.norm(n)
    if l<.05: return None
    n/=l;ax=int(np.argmax(abs(n)));k=[i for i in range(3) if i!=ax]
    V=np.concatenate(rings);_,t=tri([r[:,k] for r in rings]);t=t.reshape(-1,3)
    if len(t)==0:return None
    c=np.cross(V[t[:,1]]-V[t[:,0]],V[t[:,2]]-V[t[:,0]]).sum(0)
    if c@n<0:t=t[:,::-1]
    return V[t].reshape(-1,3)
def building(f):
    t=f['_t'];V=np.array(f['vertices'])*t['scale']+t['translate'];out=[];g=0
    for k,o in f['CityObjects'].items():
        a=o.get('attributes') or {}
        if o['type']=='Building': g=a.get('b3_h_maaiveld') or V[:,2].min()
        for ge in o.get('geometry',[]):
            if ge['lod']!='2.2':continue
            for sh in ge['boundaries']:
                for s in sh:
                    r=surf([V[x] for x in s])
                    if r is not None:out.append(r)
    P=np.concatenate(out);P=np.stack([P[:,0]-CX,P[:,2]-g,-(P[:,1]-CY)],1)
    return P
T={};city=[];ids=[]
for f in F:
    b=next((k for k,o in f['CityObjects'].items() if o['type']=='Building'),'')
    P=building(f);c=P.mean(0)
    if np.hypot(c[0],c[2])>R-15:continue
    # drop floor faces
    q=P.reshape(-1,3,3);q=q[q[:,:,1].max(1)>.6]
    kind=1 if TOWER in b else 2 if OFFICE in b else 0
    print(b[-16:],len(q)) if kind else 0
    city.append(q.reshape(-1,3));ids+= [kind]*len(q)
C=np.concatenate(city)
def flat(fn,flt=lambda p:True,simp=.4):
    g=[shape(f['geometry']).buffer(0) for f in json.load(open(fn)) if flt(f['properties'])]
    u=unary_union(g).intersection(disc).simplify(simp);out=[]
    for p in getattr(u,'geoms',[u]):
        if p.geom_type!='Polygon' or p.area<4:continue
        v,t=tri([np.array(r.coords)[:-1] for r in [p.exterior,*p.interiors]])
        t=t.reshape(-1,3);a=v[t];ar=np.cross(a[:,1]-a[:,0],a[:,2]-a[:,0]);t[ar<0]=t[ar<0][:,::-1];out.append(v[t].reshape(-1,2))
    q=np.concatenate(out);return np.stack([q[:,0]-CX,-(q[:,1]-CY)],1)
water=flat('bgt_waterdeel.json');road=flat('bgt_wegdeel.json');green=flat('bgt_begroeidterreindeel.json',simp=.8)
rail=[]
for f in json.load(open('bgt_spoor.json')):
    l=shape(f['geometry']).intersection(disc)
    for g in getattr(l,'geoms',[l]):
        if g.geom_type=='LineString' and g.length>1:
            c=np.array(g.simplify(.3).coords)[:,:2]
            for a,b in zip(c,c[1:]):rail+=[a,b]
rail=np.array(rail) if rail else np.zeros((0,2));rail=np.stack([rail[:,0]-CX,-(rail[:,1]-CY)],1)
tr=np.array([f['geometry']['coordinates'][:2] for f in json.load(open('bgt_vegetatieobject_punt.json'))])
tr=tr[np.hypot(tr[:,0]-CX,tr[:,1]-CY)<R-5];tr=np.stack([tr[:,0]-CX,-(tr[:,1]-CY)],1)
def b64(a,s=50):return base64.b64encode(np.round(a*s).astype('<i2').tobytes()).decode()
d=dict(scale=50,radius=R,b=b64(C),k=base64.b64encode(np.array(ids,'u1').tobytes()).decode(),water=b64(water),road=b64(road),green=b64(green),rail=b64(rail),trees=b64(tr))
s="// Generated from open data by tools/pack-city.py. Buildings: 3DBAG (tudelft3d/3DGI, CC BY 4.0).\n// Water, roads, rail, green, trees: BGT (Kadaster/PDOK).\nexport const CITY = "+json.dumps(d,indent=0)+" as const;\n"
open(sys.argv[1],'w').write(s)
print('kB',len(s)/1e3,'tri b',len(C)//3,'w',len(water)//3,'r',len(road)//3,'g',len(green)//3,'rail',len(rail)//2,'trees',len(tr),C.min(0),C.max(0))
t=C.reshape(-1,3,3)[np.array(ids)==1].reshape(-1,3);hi=t[t[:,1]>60];print('tower high part',hi.min(0),hi.max(0));
