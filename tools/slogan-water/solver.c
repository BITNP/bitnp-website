// Adaptive finite-volume solver. Physical lengths are in logo coordinates.
// Every shared face has one oriented velocity, including coarse/fine seams.
enum { W=224,H=144,N=W*H,C=14,R=9,S=16,NT=C*R,F=2*N,MAX_POINTS=280*138 };
#define EXPORT(name) __attribute__((export_name(#name)))
#define abs __builtin_fabs
#define sqrt __builtin_sqrt
static inline double min(double a,double b){return a<b?a:b;}
static inline double max(double a,double b){return a>b?a:b;}
static inline double sat(double a){return min(1,max(0,a));}
static inline double smooth(double a){a=sat(a);return a*a*(3-2*a);}
static inline double norm(double x,double y){return sqrt(x*x+y*y);}
typedef struct {int x,y,s;} Box;
typedef struct {double x,y,ex,ey,u,v,r,release,t;} Stroke;
typedef struct {double x,y,speed,dist;int axis,len;} Edge;
typedef struct {int a,b;double k;} Link;
static Box cells[N],plan[2][N];
static int owners[2][N],*owner=owners[0],n,m;
static unsigned char active[NT],core[NT],wasActive[NT];
static double awake[NT],touch[NT],now;
static Stroke ob;
static int saved;
static float cx[N],cy[N],wake[N],shear[N],u[N],v[N];
static Edge edges[F];
static Link graph[F];
static double oldSpeed[2][N],p[N],stir[N],ax[N],ay[N],sponge[N];
static unsigned char present[2][N];
static double inv[N],rhs[N],ap[N],res[N],dir[N];
EXPORT(mesh) Box *mesh(void){return cells;}
EXPORT(tiles) unsigned char *tiles(void){return active;}
EXPORT(touches) double *touches(void){return touch;}
EXPORT(reset) void reset(void){
 n=m=saved=0; now=0; ob=(Stroke){.t=-100};
 for(int i=0;i<N;i++){
  owner[i]=-1;
  cx[i]=cy[i]=wake[i]=shear[i]=u[i]=v[i]=0;
 }
 for(int i=0;i<NT;i++){active[i]=core[i]=wasActive[i]=0;awake[i]=touch[i]=0;}
}
static inline double sample(const float *f,double x,double y){
 x=min(W-1.001,max(.001,x)); y=min(H-1.001,max(.001,y));
 int i=x,j=y,k=i+j*W; double a=x-i,b=y-j;
 return (f[k]+((double)f[k+1]-f[k])*a)*(1-b)+(f[k+W]+((double)f[k+W+1]-f[k+W])*a)*b;
}
// Swept disk, plus the still obstacle at the end of a stroke.
static inline double distance(const Stroke *o,double x,double y,double half,int moving){
 double a=x-o->ex,b=y-o->ey;
 if(moving){
  double dx=o->ex-o->x,dy=o->ey-o->y,L=dx*dx+dy*dy;
  double t=L>0?sat(((x-o->x)*dx+(y-o->y)*dy)/L):1;
  a=x-(o->x+dx*t); b=y-(o->y+dy*t);
 }
 return norm(max(0,abs(a)-half),max(0,abs(b)-half));
}
static __attribute__((noinline)) int desired(int x,int y,int s,const Stroke *st,int count){
 double X=(x+s*.5-W/2)*7,Y=(y+s*.5-H/2)*7,near=1e9;
 for(int k=0;k<count;k++) if(now-st[k].t<.17)
  near=min(near,distance(st+k,X,Y,s*3.5,1));
 if(near<ob.r*1.13)return 1;
 if(near<105)return 2;
 if(near<163)return 4;
 int id=owner[x+s/2+(y+s/2)*W],step=s>=4?s/4:1;
 double keep=id>=0&&cells[id].s<s?.72:1,detail=0,speed=0;
 for(int j=y;j<y+s;j+=step)for(int i=x;i<x+s;i+=step){
  int k=j*W+i;
  detail=max(detail,max(abs(shear[k]),(double)wake[k]*85));
  speed=max(speed,abs(cx[k])+abs(cy[k]));
 }
 if(detail>92*keep&&speed>85)return 1;
 if(detail>39*keep&&speed>43)return 2;
 if(detail>15*keep&&speed>20)return 4;
 return speed>18*keep?8:16;
}
static int divide(int x,int y,int s,int pos,const Stroke *st,int count){
 if(s>1&&desired(x,y,s,st,count)<s){
  int h=s/2;
  for(int b=0;b<4;b++)pos=divide(x+(b%2)*h,y+(b/2)*h,h,pos,st,count);
 }else plan[0][pos++]=(Box){x,y,s};
 return pos;
}
static inline int tile(int x,int y){return x/S+y/S*C;}
static inline int at(const int *map,int x,int y){
 return (unsigned)x<W&&(unsigned)y<H?map[y*W+x]:-1;
}
static inline int finer(const Box *B,int id,int s){return id>=0&&B[id].s*2<s;}
static void stamp(int *map,Box *B,int size){
 for(int k=0;k<N;k++)map[k]=-1;
 for(int i=0;i<size;i++){
  Box b=B[i];
  for(int j=b.y;j<b.y+b.s;j++)for(int a=b.x;a<b.x+b.s;a++)map[j*W+a]=i;
 }
}
// Cache the old flux raster just before the next topology change.
static __attribute__((noinline)) void snapshot(void){
 // Transfer coincident flux by length, interpolate only newly split interiors.
 for(int i=0;i<2;i++)for(int j=0;j<N;j++)present[i][j]=0;
 for(int i=0;i<m;i++){
  Edge e=edges[i];int d=e.axis,step=d?1:W;
  int start=(int)(e.x-(d?e.len*.5:0))+W*(int)(e.y-(d?0:e.len*.5));
  for(int j=0;j<e.len;j++){
   int k=start+step*j;present[d][k]=1;oldSpeed[d][k]=e.speed;
  }
 }
 saved=1;
}
static __attribute__((noinline)) void rebuild(Box *B,int size,int *map){
 if(!saved)snapshot();
 for(int i=0;i<size;i++){
  Box b=B[i];double sum=0;
  for(int y=b.y;y<b.y+b.s;y++)for(int x=b.x;x<b.x+b.s;x++){
   int q=owner[y*W+x]; if(q>=0)sum+=p[q];
  }
  rhs[i]=sum/(b.s*b.s);
 }
 n=size;m=0;owner=map;
 for(int i=0;i<n;i++){
  Box b=cells[i]=B[i];p[i]=rhs[i];
  int x=b.x,y=b.y,s=b.s,h=s/2;
  sponge[i]=(at(map,x-1,y+h)<0||at(map,x+s,y+h)<0||at(map,x+h,y-1)<0||at(map,x+h,y+s)<0)?3.2:0;
  for(int d=0;d<2;d++){
   int line=(d?y:x)+s,step=d?1:W;
   if(line>=(d?H:W))continue;
   for(int a=0;a<s;){
    int t=(d?x:y)+a,k=d?line*W+t:t*W+line,q=map[k],len=1;
    while(a+len<s&&map[k+step*len]==q)len++;
    if(q>=0){
     double speed=0,mid=t+len*.5;
     for(int j=0;j<len;j++){
      int idx=k+step*j;
      speed+=present[d][idx]?oldSpeed[d][idx]:sample(d?cy:cx,d?t+j:line-.5,d?line-.5:t+j);
     }
     graph[m]=(Link){i,q,0};
     edges[m++]=(Edge){d?mid:line,d?line:mid,speed/len,(s+B[q].s)*.5,d,len};
    }
    a+=len;
   }
  }
 }
}
static __attribute__((noinline)) int layout(const Stroke *st,int count){
 for(int t=0;t<NT;t++){
  int x=t%C*S,y=t/C*S;double speed=0;
  for(int j=y;j<y+S;j+=3)for(int i=x;i<x+S;i+=3){
   int k=i+j*W;
   if(abs(shear[k])>6||wake[k]>.027)speed=max(speed,abs(cx[k])+abs(cy[k]));
  }
  if(speed>(core[t]?13:27))awake[t]=now+.20;
  core[t]=touch[t]>now||awake[t]>now;
 }
 int size=0;
 for(int t=0;t<NT;t++){
  int col=t%C,row=t/C,on=0;
  for(int j=row-1;j<=row+1;j++)for(int i=col-1;i<=col+1;i++)
   if((unsigned)i<C&&(unsigned)j<R)on|=core[i+j*C];
  active[t]=on;
  if(on)size=divide(col*S,row*S,S,size,st,count);
 }
 int *map=owner==owners[0]?owners[1]:owners[0];Box *B=plan[0];
 // Balance 2:1 across root boundaries before building the graph.
 for(int pass=0;;pass++){
  stamp(map,B,size);if(pass==4)break;
  Box *out=B==plan[0]?plan[1]:plan[0];int next=0;
  for(int i=0;i<size;i++){
   Box b=B[i];int x=b.x,y=b.y,s=b.s,h=s/2,split=0;
   if(s>2)for(int a=0;a<s&&!split;a++){
    split=finer(B,at(map,x-1,y+a),s)||finer(B,at(map,x+s,y+a),s)||
          finer(B,at(map,x+a,y-1),s)||finer(B,at(map,x+a,y+s),s);
   }
   if(split)for(int j=0;j<4;j++)out[next++]=(Box){x+j%2*h,y+j/2*h,h};
   else out[next++]=b;
  }
  if(next==size)break;
  size=next; B=out;
 }
 if(n==size){
  int i=0;
  while(i<n&&B[i].x==cells[i].x&&B[i].y==cells[i].y&&B[i].s==cells[i].s)i++;
  if(i==n)return 0;
 }
 rebuild(B,size,map);return 1;
}
static __attribute__((noinline)) void transport(double dt,const Stroke *st,int count){
 double dx=dt/7,strength=.94*(1-smooth((now-ob.t-.024)/.14));
 for(int i=0;i<n;i++){
  Box b=cells[i];double x=b.x+b.s*.5,y=b.y+b.s*.5;
  int direct=b.s==1&&b.x>0&&b.y>0&&b.x<W-1&&b.y<H-1,k=b.y*W+b.x;
  double a=direct?cx[k]:sample(cx,x-.5,y-.5),c=direct?cy[k]:sample(cy,x-.5,y-.5);
  double q=sample(wake,x-.5-dx*a,y-.5-dx*c)*(1-2.1*dt);
  for(int j=0;j<count;j++){
   double dist=distance(st+j,(x-W/2)*7,(y-H/2)*7,0,1);
   q=max(q,st[j].release*(1-smooth((dist-st[j].r*.69)/(st[j].r*.86))));
  }
  stir[i]=q;
 }
 for(int i=0;i<m;i++){
  Edge *e=edges+i;Link *l=graph+i;
  double x=e->x-.5,y=e->y-.5,a=sample(cx,x,y),b=sample(cy,x,y),base=e->axis?b:a;
  double moved=sample(e->axis?cy:cx,x-dx*a,y-dx*b);
  double memory=.73*(1-smooth(abs(base)*dx/1.75));
  double drag=1-dt*(1.35+(sponge[l->a]+sponge[l->b])*.5);
  double speed=drag*(moved+(e->speed-base)*memory),normal=1;
  for(int j=0;j<(count?count:(strength>0));j++){
   const Stroke *s=count?st+j:&ob;
   double dist=distance(s,(e->x-W/2)*7,(e->y-H/2)*7,0,count);
   double soft=7*max(1.45,e->len*.83);
   double cover=strength*(1-smooth((dist-s->r+soft*.52)/soft));
   speed+=((count?(e->axis?s->v:s->u)*.59:0)-speed)*cover;
   normal=min(normal,1-cover);
  }
  e->speed=speed;l->k=e->len*normal/e->dist;
 }
}
// Jacobi-preconditioned conjugate gradients on the shared graph.
static __attribute__((noinline)) void project(void){
 for(int i=0;i<n;i++){p[i]*=.8;rhs[i]=inv[i]=ap[i]=0;}
 for(int i=0;i<m;i++){
  Link l=graph[i];int a=l.a,b=l.b;double flux=edges[i].speed*edges[i].len;
  rhs[a]-=flux;rhs[b]+=flux;inv[a]+=l.k;inv[b]+=l.k;
  double force=l.k*(p[a]-p[b]);ap[a]+=force;ap[b]-=force;
 }
 double error=0;
 for(int i=0;i<n;i++){
  inv[i]=inv[i]>0?1/inv[i]:0;res[i]=rhs[i]-ap[i];
  dir[i]=res[i]*inv[i];error+=res[i]*dir[i];
 }
 for(int it=0;it<25&&error>1e-4;it++){
  for(int i=0;i<n;i++)ap[i]=0;
  for(int i=0;i<m;i++){
   Link l=graph[i];double change=l.k*(dir[l.a]-dir[l.b]);
   ap[l.a]+=change;ap[l.b]-=change;
  }
  double curve=0;
  for(int i=0;i<n;i++)curve+=dir[i]*ap[i];
  if(curve<1e-8)break;
  double step=error/curve,next=0;
  for(int i=0;i<n;i++){
   p[i]+=step*dir[i];res[i]-=step*ap[i];next+=res[i]*res[i]*inv[i];
  }
  double ratio=next/error;
  for(int i=0;i<n;i++)dir[i]=res[i]*inv[i]+ratio*dir[i];
  error=next;
 }
 for(int i=0;i<m;i++){
  Link l=graph[i];edges[i].speed-=l.k*(p[l.b]-p[l.a])/edges[i].len;
 }
}
static inline int neighbor(int x,int y,int i){int a=at(owner,x,y);return a<0?i:a;}
static __attribute__((noinline)) void reconstruct(void){
 for(int i=0;i<n;i++)ax[i]=ay[i]=0;
 for(int i=0;i<m;i++){
  Link l=graph[i]; Edge e=edges[i];double *field=e.axis?ay:ax,flux=e.speed*e.len;
  field[l.a]+=flux;field[l.b]+=flux;
 }
 for(int i=0;i<n;i++){ax[i]/=2*cells[i].s;ay[i]/=2*cells[i].s;}
 for(int t=0;t<NT;t++){
  if(wasActive[t]&&!active[t]){
   int k=t%C*S+t/C*S*W;
   for(int y=0;y<S;y++)for(int x=0;x<S;x++){
    int j=k+y*W+x;cx[j]=cy[j]=wake[j]=shear[j]=u[j]=v[j]=0;
   }
  }
  wasActive[t]=active[t];
 }
 for(int i=0;i<n;i++){
  Box z=cells[i];int s=z.s;
  if(s==1){
   int x=z.x,y=z.y,k=x+y*W;
   int a=neighbor(x-1,y,i),b=neighbor(x+1,y,i),c=neighbor(x,y-1,i),d=neighbor(x,y+1,i);
   cx[k]=ax[i];cy[k]=ay[i];wake[k]=stir[i];
   shear[k]=(ay[b]-ay[a])*2/(cells[a].s+2+cells[b].s)-(ax[d]-ax[c])*2/(cells[c].s+2+cells[d].s);
   continue;
  }
  for(int y=z.y;y<z.y+s;y++){
   int a=neighbor(z.x-1,y,i),b=neighbor(z.x+s,y,i);
   double xx=cells[a].s+2*s+cells[b].s;
   for(int x=z.x;x<z.x+s;x++){
    int c=neighbor(x,z.y-1,i),d=neighbor(x,z.y+s,i),k=y*W+x;
    double yy=cells[c].s+2*s+cells[d].s;
    double gx=(2*(x-z.x)+1-s)/xx,gy=(2*(y-z.y)+1-s)/yy;
    cx[k]=ax[i]+(ax[b]-ax[a])*gx+(ax[d]-ax[c])*gy;
    cy[k]=ay[i]+(ay[b]-ay[a])*gx+(ay[d]-ay[c])*gy;
    shear[k]=(ay[b]-ay[a])*2/xx-(ax[d]-ax[c])*2/yy;
    wake[k]=stir[i];
   }
  }
 }
 for(int t=0;t<NT;t++)if(active[t]){
  int row=t/C*S,col=t%C*S;
  for(int y=row;y<row+S;y++)for(int x=col;x<col+S;x++){
   int k=x+y*W;u[k]=x?.5*((double)cx[k]+cx[k-1]):0;v[k]=y?.5*((double)cy[k]+cy[k-W]):0;
  }
 }
}
EXPORT(field) int field(double time,double dt,int adapt,const Stroke *st,int count,int prepare){
 now=time;if(count)ob=st[count-1];
 int changed=adapt&&layout(count?st:&ob,count?count:1);
 if(n){transport(dt,st,count);project();}
 saved=0;
 if(prepare&&n)snapshot();
 reconstruct();return changed?~n:n;
}
EXPORT(U) float *U(void){return u;}
EXPORT(V) float *V(void){return v;}
EXPORT(Wake) float *Wake(void){return wake;}
extern unsigned char __heap_base;
EXPORT(buffer) void *buffer(void){return &__heap_base;}

// Shared position buffers are read directly by Canvas; no per-step copies.
typedef struct {double x,y,q,fx,fy;} Point;
static Point points[MAX_POINTS];
static float X[MAX_POINTS],Y[MAX_POINTS],DX[MAX_POINTS],DY[MAX_POINTS],memory[MAX_POINTS];
EXPORT(pointData) Point *pointData(void){return points;}
EXPORT(coordX) float *coordX(void){return X;}
EXPORT(coordY) float *coordY(void){return Y;}
EXPORT(clearPoints) void clearPoints(int count){
 for(int i=0;i<count;i++){X[i]=points[i].x;Y[i]=points[i].y;DX[i]=DY[i]=memory[i]=0;}
}
// exp(-a) by diagonal Pade [6/6]. dt <= 1/120 so a <= 0.439.
static inline double decay(double a){
 double t=a*a,even=665280+t*(75600+t*(840+t)),odd=a*(332640+t*(10080+t*42));
 return (even-odd)/(even+odd);
}
EXPORT(movePoints) int movePoints(double dt,int count){
 int changed=0,near=now-ob.t<.11;
 double rim=ob.r+7,speed=max(.00000001,norm(ob.u,ob.v)),nx=ob.u/speed,ny=ob.v/speed;
 for(int i=0;i<count;i++){
  Point pt=points[i];double x=X[i],y=Y[i],rx=pt.x-x,ry=pt.y-y,r2=rx*rx+ry*ry;
  if(!n&&memory[i]<.003&&r2<.001){
   X[i]=pt.x;Y[i]=pt.y;DX[i]=DY[i]=memory[i]=0; continue;
  }
  changed=1;
  double px=(x+pt.fx)/7+W/2+.5*dt*DX[i]/7,py=(y+pt.fy)/7+H/2+.5*dt*DY[i]/7;
  double sx=px,sy=py;
  if(near){
   double ox=(px-W/2)*7-ob.ex,oy=(py-H/2)*7-ob.ey,d2=ox*ox+oy*oy;
   if(d2<rim*rim){
    double side=nx*oy-ny*ox,blend=1-sqrt(d2)/rim;
    if(!side)side=pt.q-.5;
    double lateral=blend*blend*rim*((side>0)-(side<0));
    double a=ox-ny*lateral,b=oy+nx*lateral,extend=max(1,rim/max(7,norm(a,b)));
    sx+=(a*extend-ox)/7;sy+=(b*extend-oy)/7;
   }
  }
  double U=n?sample(u,sx,sy-.5):0,V=n?sample(v,sx-.5,sy):0,w=n?sample(wake,px-.5,py-.5):0;
  if(!(U||V||w||memory[i]||r2||DX[i]||DY[i]))continue;
  double local=max(w*1.42,min(.7,norm(U,V)/410));
  memory[i]=max(local,memory[i]*decay(dt*(1.39+.42*pt.q)));
  double release=smooth((memory[i]-.105)/.64);
  double restore=(1-release)*(3.9+.55*pt.q)/sqrt(1+r2/33500);
  double drag=1-decay(dt/(.019+.019*pt.q));
  DX[i]+=drag*(U+restore*rx-DX[i]);DY[i]+=drag*(V+restore*ry-DY[i]);
  X[i]+=dt*DX[i];Y[i]+=dt*DY[i];
 }
 return changed;
}
