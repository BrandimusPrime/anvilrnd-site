import trimesh, numpy as np
from shapely.ops import unary_union
from shapely.geometry import Polygon
m = trimesh.load('source.stl')
lh=0.2; zs=np.arange(lh/2, m.bounds[1][2], lh)
secs = m.section_multiplane(plane_origin=[0,0,0], plane_normal=[0,0,1], heights=list(zs))
polys=[]
for s in secs:
    if s is None: polys.append(Polygon()); continue
    polys.append(unary_union(list(s.polygons_full)))
A=np.array([p.area for p in polys]); print('sliced vol cm3', A.sum()*lh/1000)
for wall in (1.26,):
  for top,bot in ((5,3),):
    inner=[p.buffer(-wall) for p in polys]
    for inf in (0.15,0.20):
        tot=0
        for i,p in enumerate(polys):
            inn=inner[i]
            if inn.is_empty: tot+=p.area; continue
            core=inn
            for j in range(i-bot,i+top+1):
                if j<0 or j>=len(polys): core=Polygon(); break
                core=core.intersection(polys[j])
            skin=inn.area-core.area
            tot+=(p.area-inn.area)+skin+core.area*inf
        v=tot*lh/1000
        print(f'wall {wall} top{top}/bot{bot} infill {inf}: {v:.1f} cm3 PETG {v*1.27:.1f} g PLA {v*1.24:.1f} g')
