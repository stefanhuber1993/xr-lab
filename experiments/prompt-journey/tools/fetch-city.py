"""Download the open data for pack-city.py into the current folder (bag.json, bgt_*.json).
Run in an empty folder: python fetch-city.py && python pack-city.py <repo>/src/scene-assets/city-data.ts
pack-city.py needs numpy, mapbox_earcut, shapely."""
import json,subprocess,time
url="https://api.3dbag.nl/collections/pand/items?bbox=124900,485050,125950,485950&limit=50"
feats=[];n=0
while url and n<25:
    r=subprocess.run(["curl","-sS","-f","-m","90",url],capture_output=True,text=True)
    if r.returncode: print("stop",n,r.stderr[:200]); break
    d=json.loads(r.stdout); n+=1
    for f in d['features']: f['_t']=d['metadata']['transform']; feats.append(f)
    url=next((l['href'] for l in d.get('links',[]) if l['rel']=='next'),None); time.sleep(.5)
json.dump(feats,open('bag.json','w')); print(n,len(feats), url)
rows=[]
for f in feats:
    for k,o in f['CityObjects'].items():
        a=o.get('attributes')
        if o['type']=='Building' and a:
            t=f['_t'];v=f['vertices'];xs=[p[0]*t['scale'][0]+t['translate'][0] for p in v];ys=[p[1]*t['scale'][1]+t['translate'][1] for p in v]
            g=a.get('b3_h_maaiveld')or 0
            rows.append((round((a.get('b3_h_dak_max')or 0)-g,1),k[-16:],a.get('oorspronkelijkbouwjaar'),round(a.get('b3_opp_grond')or 0),[round(min(xs)),round(max(xs)),round(min(ys)),round(max(ys))]))
rows.sort(key=lambda r:-r[0])
for r in rows[:22]: print(r)
for name,x,y in(("office140",125528,485514),("ams17",125280.7,485551.3)):
    print(name,[r for r in rows if r[4][0]<=x<=r[4][1] and r[4][2]<=y<=r[4][3]])
import json,subprocess,time,collections
base="https://api.pdok.nl/lv/bgt/ogc/v1/collections"
r=subprocess.run(["curl","-sS","-m","60",base+"?f=json"],capture_output=True,text=True)
print([c['id'] for c in json.loads(r.stdout)['collections']])
import math
def ll(x,y):
    dx=(x-155000)*1e-5;dy=(y-463000)*1e-5
    la=52.15517440+(3235.65389*dy-32.58297*dx*dx-0.2475*dy*dy-0.84978*dx*dx*dy-0.0655*dy**3)/3600
    lo=5.38720621+(5260.52916*dx+105.94684*dx*dy+2.45656*dx*dy*dy-0.81885*dx**3)/3600
    return lo,la
a=ll(124950,485080);b=ll(125850,485980)
bbox=f"{a[0]:.6f},{a[1]:.6f},{b[0]:.6f},{b[1]:.6f}"
for c in ["waterdeel","wegdeel","spoor","vegetatieobject_punt","begroeidterreindeel"]:
    url=f"{base}/{c}/items?f=json&limit=1000&bbox={bbox}&crs=http://www.opengis.net/def/crs/EPSG/0/28992"
    out=[]
    while url and len(out)<20000:
        r=subprocess.run(["curl","-sS","-f","-m","90",url],capture_output=True,text=True)
        if r.returncode: print(c,r.stderr[:200]);break
        d=json.loads(r.stdout);out+=d['features'];url=next((l['href'] for l in d['links'] if l['rel']=='next'),None);time.sleep(.3)
    out=[f for f in out if not f['properties'].get('eind_registratie') and not f['properties'].get('object_eind_tijd')]
    json.dump(out,open(f'bgt_{c}.json','w'))
    print(c,len(out),collections.Counter(f['geometry']['type'] for f in out), json.dumps(out[0])[:500] if out else '')
