using System;
using System.IO;
using System.Linq;
using System.Drawing;
using System.Drawing.Imaging;
using System.Reflection;
using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// Layout-only regression. Generated fixtures and profiles never use installed data.
internal static class StartupLayoutTests
{
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
    private static readonly List<object> Evidence = new List<object>();
    private static readonly List<string> Failures = new List<string>();
    private static readonly List<string> Regressions = new List<string>();
    private static bool baseline;
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("dwmapi.dll")] private static extern int DwmFlush();
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr window,out RectangleNative rectangle);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr window,ref Point point);
    [StructLayout(LayoutKind.Sequential)] private struct RectangleNative { internal int Left,Top,Right,Bottom; }
    private static void Check(bool condition, string description) {
        Console.WriteLine((condition ? "PASS: " : baseline ? "REGRESSION: " : "FAIL: ") + description);
        if (!condition && !baseline) Failures.Add(description);
        if (!condition && baseline) Regressions.Add(description);
    }
    private static async Task Wait(Func<Task<bool>> test, string description) {
        var clock = Stopwatch.StartNew();
        while (!await test()) { if (clock.ElapsedMilliseconds > 45000) throw new Exception("Timeout: " + description); await Task.Delay(25); }
    }
    private static RectangleF Expected(Size size, float scale, string part) {
        if (baseline) return LegacyExpected(size,scale,part);
        float w=size.Width/scale, h=size.Height/scale;
        float x=Math.Max(24,Math.Min(w*224/1440,w-284)), y=Math.Max(0,Math.Min(h*.55784f,h-150));
        float width=Math.Min(260,w-48);
        if (part=="paper") return new RectangleF(0,0,size.Width,size.Height);
        if (part=="track") return new RectangleF(x*scale,y*scale,width*scale,3*scale);
        if (part=="label") return new RectangleF(x*scale,(y+20)*scale,width*scale,42*scale);
        float mark=Math.Min(274,Math.Min(w*.32f,h*.38f)), fraction=mark/274;
        float centerY=y-118*fraction-32*(1-fraction);
        return new RectangleF((x-4*fraction)*scale,(centerY-68*mark/310)*scale,mark*scale,136*mark/310*scale);
    }
    private static RectangleF LegacyExpected(Size size,float scale,string part) {
        float w=size.Width/scale, h=size.Height/scale;
        float rail=w<650 ? 52 : 56, side=w<650 ? 25 : 29, key=w<650 ? 42 : w<820 ? 49 : 53;
        float cap=w<650 ? 80 : key, edge=w<650 ? 8 : 10;
        if (part=="logo") return new RectangleF((rail-side)*scale/2,(key-side)*scale/2,side*scale,side*scale);
        if (part=="paper") return new RectangleF(rail*scale,cap*scale,(w-rail-edge)*scale,(h-cap-edge)*scale);
        float left=(w+rail-edge-260)/2, mid=(h+cap-edge)/2;
        if (part=="track") return new RectangleF(left*scale,(mid+17)*scale,260*scale,3*scale);
        return new RectangleF(left*scale,(mid-37)*scale,260*scale,42*scale);
    }
    private static Rectangle Probe(RectangleF region,int inset=0) {
        var probe=Rectangle.Round(region);probe.Offset(-inset,-inset);probe.Inflate(2,2);
        return probe;
    }
    private static object Rect(RectangleF value) { return new { x = value.X, y = value.Y, width = value.Width, height = value.Height }; }
    private static Rectangle FindInk(Bitmap bitmap, Rectangle search, Color background,int threshold=20) {
        search.Intersect(new Rectangle(Point.Empty, bitmap.Size));
        int left = search.Right, right = -1, top = search.Bottom, bottom = -1;
        for (int y = search.Top; y < search.Bottom; y++) for (int x = search.Left; x < search.Right; x++) {
            Color pixel=bitmap.GetPixel(x,y);
            if(Math.Abs(pixel.R-background.R)+Math.Abs(pixel.G-background.G)+Math.Abs(pixel.B-background.B)<=threshold)continue;
            left = Math.Min(left,x); right = Math.Max(right,x); top = Math.Min(top,y); bottom = Math.Max(bottom,y);
        }
        return right < left ? Rectangle.Empty : Rectangle.FromLTRB(left,top,right+1,bottom+1);
    }
    private static RectangleF ExpectedInk(RectangleF logo) {
        if (baseline) return logo;
        // H has a 310 × 136 viewBox. Its visible strokes start at (6,17).
        float unit=logo.Width/310;
        return new RectangleF(logo.X+6*unit,logo.Y+17*unit,304*unit,112.2f*unit);
    }
    private static bool Near(Bitmap image,int x,int y,int rgb,int tolerance=36) {
        var pixel=image.GetPixel(x,y);
        return Math.Abs(pixel.R-(rgb>>16))+Math.Abs(pixel.G-((rgb>>8)&255))+Math.Abs(pixel.B-(rgb&255))<=tolerance;
    }
    private static void CheckArtwork(Bitmap image,bool dark,string sample) {
        // Interior color samples from the approved 07 B artwork, away from antialiasing.
        int paper=dark?0x1c1c1d:0xffffff;
        Check(Near(image,2,2,paper,3) && Near(image,image.Width/2,4,paper,3) &&
              Near(image,4,image.Height/2,paper,3) && Near(image,4,image.Height-4,paper,3),
              sample+" uses one edge-to-edge surface without the old rail or frame");
        if (image.Width!=1440 || image.Height!=925) return;
        Check(Near(image,230,400,dark?0xf2f0eb:0x171f1f) && Near(image,410,400,dark?0x91c9c0:0x3d7975),
              sample+" shows the original two-tone H wordmark");
        Check(Near(image,1120,620,dark?0x8daea5:0xd4e5df) && Near(image,1410,686,dark?0x4b7f75:0x53847b) &&
              Near(image,1142,892,dark?0x356760:0x4a7b74),sample+" shows the pale outer page over the darker inner leaf");
        Check(Near(image,1249,847,0x284247) && Near(image,1364,793,0x284247) &&
              Near(image,1310,848,0xedd1aa) && Near(image,1340,719,0x224144),
              sample+" shows both eyes and the dark corner of the warm peeking character");
    }
    private static int FullLabelHeight(string label,float scale,int dpi) {
        using(var image=new Bitmap((int)(260*scale),(int)(110*scale))) {
            image.SetResolution(dpi,dpi);
            using(var graphics=Graphics.FromImage(image))using(var font=new Font("Microsoft YaHei UI",14*scale,FontStyle.Regular,GraphicsUnit.Pixel)) {
                graphics.Clear(Color.White);TextRenderer.DrawText(graphics,label,font,new Rectangle(Point.Empty,image.Size),Color.Black,TextFormatFlags.HorizontalCenter|TextFormatFlags.WordBreak|TextFormatFlags.NoPadding);
            }
            return FindInk(image,new Rectangle(Point.Empty,image.Size),Color.White).Height;
        }
    }
    private static Rectangle FindColor(Bitmap image,Rectangle search,Color target) {
        search.Intersect(new Rectangle(Point.Empty,image.Size));int left=search.Right,right=-1,top=search.Bottom,bottom=-1;
        for(int y=search.Top;y<search.Bottom;y++)for(int x=search.Left;x<search.Right;x++) {
            Color c=image.GetPixel(x,y);if(Math.Abs(c.R-target.R)+Math.Abs(c.G-target.G)+Math.Abs(c.B-target.B)<24){left=Math.Min(left,x);right=Math.Max(right,x);top=Math.Min(top,y);bottom=Math.Max(bottom,y);}
        }
        return right<left?Rectangle.Empty:Rectangle.FromLTRB(left,top,right+1,bottom+1);
    }
    private static object NativeOffscreen(string resources,string output,int dpi,int logicalWidth,int logicalHeight,string label,string suffix,bool dark=false) {
        float scale=dpi/96f; var size=new Size((int)Math.Round(logicalWidth*scale),(int)Math.Round(logicalHeight*scale));
        string imagePath=Path.Combine(output,"native-"+dpi+"-"+suffix+".png");
        using(var panel=new StartupFeedbackPanel(resources)) using(var image=new Bitmap(size.Width,size.Height)) {
            panel.Size=size; panel.SetTheme(dark?"dark":"light"); panel.Visible=false; panel.SetStage(2,label); panel.CaptureProgress();
            image.SetResolution(dpi,dpi);
            MethodInfo paint=typeof(StartupFeedbackPanel).GetMethod("PaintContent",BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.Public);
            using(var graphics=Graphics.FromImage(image)) {
                graphics.Clear(panel.BackColor);
                if(paint!=null)paint.Invoke(panel,new object[]{graphics,size,scale});
                else typeof(StartupFeedbackPanel).GetMethod("OnPaint",BindingFlags.Instance|BindingFlags.NonPublic).Invoke(panel,new object[]{new PaintEventArgs(graphics,new Rectangle(Point.Empty,size))});
            }
            image.Save(imagePath,ImageFormat.Png);
            RectangleF expectedLogo=Expected(size,scale,"logo"), expectedTrack=Expected(size,scale,"track"), expectedLabel=Expected(size,scale,"label");
            Rectangle logo=FindInk(image,Probe(expectedLogo),image.GetPixel(1,1),52);
            if (!baseline) CheckArtwork(image,dark,"native "+dpi+" "+suffix);
            Rectangle track=FindInk(image,Probe(expectedTrack),panel.BackColor);
            var ink=ExpectedInk(expectedLogo);
            bool correctLogo=Math.Abs(logo.Width-ink.Width)<=2 && Math.Abs(logo.Height-ink.Height)<=2 && Math.Abs(logo.Y-ink.Y)<=2 && Math.Abs(logo.X-ink.X)<=2;
            bool correctTrack=Math.Abs(track.Width-expectedTrack.Width)<=2 && Math.Abs(track.Height-expectedTrack.Height)<=2 && Math.Abs(track.Y-expectedTrack.Y)<=2 && Math.Abs(track.X-expectedTrack.X)<=2;
            Check(correctLogo,"native mark has the expected ink bounds: "+dpi+" "+suffix);
            Check(correctTrack,"native continuous track is in position: "+dpi+" "+suffix);
            Rectangle labelInk=FindInk(image,Probe(expectedLabel),panel.BackColor);
            int labelReference=FullLabelHeight(label,scale,dpi);
            if (!baseline) Check(Math.Abs(labelInk.Left-track.Left)<=4*scale,"native status aligns to track start: "+dpi+" "+suffix);
            Check(!labelInk.IsEmpty && labelInk.Height>=labelReference-2 && labelInk.Bottom<=expectedLabel.Bottom+2,"native status remains complete within two logical21 lines: "+dpi+" "+suffix);
            Rectangle fill=FindColor(image,Rectangle.Ceiling(expectedTrack),dark ? Color.FromArgb(223,188,141) : Color.FromArgb(9,106,89));
            Check(Math.Abs(fill.Width-expectedTrack.Width*.42)<=2,"native fill uses the same interface milestone as HTML: "+dpi+" "+suffix);
            var record=new { kind="native-offscreen",dpi=dpi,scale=scale,size=new{width=size.Width,height=size.Height},sample=suffix,png=imagePath,paintContent=paint!=null,logo=Rect(logo),track=Rect(track),fill=Rect(fill),label=Rect(labelInk),labelReferenceInkHeight=labelReference,expected=new{logo=Rect(ink),logoBox=Rect(expectedLogo),track=Rect(expectedTrack),label=Rect(expectedLabel)},regression=!correctLogo||!correctTrack };
            Evidence.Add(record);
            if (!baseline && suffix.StartsWith("07b-")) {
                // Exercise the same translated, reused buffers as WM_PAINT.
                // Check that a smaller label repaint neither clips the text
                // nor overwrites the moving corner from the preceding frame.
                var tile=typeof(StartupFeedbackPanel).GetMethod("PaintTile",BindingFlags.Instance|BindingFlags.NonPublic);
                if (tile!=null) using(var partial=new Bitmap(size.Width,size.Height,PixelFormat.Format32bppRgb)) {
                    using(var graphics=Graphics.FromImage(partial)) {
                        graphics.Clear(panel.BackColor);
                        foreach (var region in new [] {Probe(expectedLogo,0),new Rectangle(960,481,480,444),
                                Rectangle.Union(Probe(expectedLabel),Probe(expectedTrack)),Probe(expectedTrack)})
                            tile.Invoke(panel,new object[]{graphics,region,scale,1084d});
                    }
                    CheckArtwork(partial,dark,"07 B tiles "+suffix);
                    var inkAfter=FindInk(partial,Probe(expectedLabel),panel.BackColor);
                    Check(!inkAfter.IsEmpty && Math.Abs(inkAfter.Left-labelInk.Left)<=1 && Math.Abs(inkAfter.Top-labelInk.Top)<=1 &&
                          Math.Abs(inkAfter.Height-labelInk.Height)<=1,"07 B "+suffix+" preserves the translated status after progress repaint");
                }
                // Exercise the moving portrait too. PaintContent alone only tests the resting bitmap.
                var draw=typeof(StartupFeedbackPanel).GetMethod("PaintStatus",BindingFlags.Instance|BindingFlags.NonPublic);
                foreach (double ms in new[]{540d,692d,1084d}) {
                    using (var graphics=Graphics.FromImage(image)) {
                        graphics.Clear(panel.BackColor);
                        draw.Invoke(panel,new object[]{graphics,size,scale,ms});
                    }
                    image.Save(Path.Combine(output,"motion-"+suffix+"-"+ms+".png"),ImageFormat.Png);
                    if (ms==540) Check(!Near(image,1364,793,0x284247),"07 B "+suffix+" keeps the eyes below the paper at first");
                    if (ms==692) Check(Near(image,1261,890,0x284247) && Near(image,1375,843,0x284247) &&
                        !Near(image,1249,847,0x284247),"07 B "+suffix+" raises both eyes before the final tilt");
                    if (ms==1084) CheckArtwork(image,dark,"07 B moving "+suffix);
                }
            }
            return record;
        }
    }
    private static void CopyArtwork(string resources,string web) {
        string folder=baseline?"branding":Path.Combine("branding","startup");
        Directory.CreateDirectory(Path.Combine(web,folder));
        string[] files=baseline?new[]{"app-128.png"}:new[]{"word-light.png","word-dark.png","fold-light.png","fold-dark.png","face.png"};
        foreach(string file in files) File.Copy(Path.Combine(resources,folder,file),Path.Combine(web,folder,file),true);
    }
    private static async Task ActualNative(string resources,string output) {
        // Deliberately omit index.html so the genuine ReaderForm surface remains reachable.
        string web=Path.Combine(output,"native-static-web");
        CopyArtwork(resources,web);
        using(var form=new ReaderForm(new string[0],Path.Combine(output,"native-isolated-profile"),web,false)) {
            form.ShowInTaskbar=false; form.StartPosition=FormStartPosition.Manual; form.TopMost=true;
            form.Show();
            uint dpi=GetDpiForWindow(form.Handle); float scale=dpi/96f;
            form.ClientSize=new Size((int)(720*scale),(int)(480*scale));
            Rectangle area=Screen.FromHandle(form.Handle).WorkingArea; form.Location=new Point(area.Left+(area.Width-form.Width)/2,area.Top+(area.Height-form.Height)/2);
            var panel=(StartupFeedbackPanel)form.Controls.Find("startup-feedback",true).Single();
            FieldInfo initializationFailed=typeof(ReaderForm).GetField("startupInitializationFailed",BindingFlags.Instance|BindingFlags.NonPublic);
            await Wait(()=>Task.FromResult((bool)initializationFailed.GetValue(form)),"native fixture missing-resource initialization settled");
            // Shown initializes asynchronously. Set the static layout milestone only after
            // that intentional missing-resource failure, so it cannot overwrite our fixture.
            panel.Hide();panel.SetTheme("light");panel.SetError(false);panel.SetStage(2,"正在准备阅读界面…");panel.Show();panel.BringToFront();
            panel.CaptureProgress();form.Refresh();DwmFlush();
            RectangleNative physical;GetClientRect(panel.Handle,out physical);Point origin=Point.Empty;ClientToScreen(panel.Handle,ref origin);
            Rectangle physicalClient=new Rectangle(origin.X,origin.Y,physical.Right-physical.Left,physical.Bottom-physical.Top);
            // Exclude compositor edge/shadow pixels. This remains a direct desktop
            // crop of the startup panel and never captures adjacent application content.
            Rectangle screen=physicalClient;screen.Inflate(-20,-20);
            Check(Screen.FromHandle(form.Handle).Bounds.Contains(screen),"actual native screenshot region is entirely the controlled fixture");
            string path=Path.Combine(output,"native-actual-window.png");
            // Windows can still composite its show animation after Refresh/DwmFlush.
            // Require an opaque fixture background before accepting a desktop crop.
            await Wait(()=>Task.FromResult(ScreenIsOpaque(screen,panel.BackColor)),"controlled native window is opaque and fully painted");
            string previous=null;int stable=0;
            await Wait(()=>{
                using(var sample=new Bitmap(screen.Width,screen.Height))using(var graphics=Graphics.FromImage(sample)){
                    graphics.CopyFromScreen(screen.Location,Point.Empty,screen.Size);
                    string signature=FindInk(sample,Probe(Expected(physicalClient.Size,scale,"track"),20),panel.BackColor).ToString();
                    stable=signature==previous?stable+1:0;previous=signature;
                    return Task.FromResult(stable>=4);
                }
            },"controlled native compositor geometry stops changing");
            Rectangle actualLogo,actualTrack,actualLabel;
            using(var image=new Bitmap(screen.Width,screen.Height))using(var graphics=Graphics.FromImage(image)){
                graphics.CopyFromScreen(screen.Location,Point.Empty,screen.Size);image.Save(path,ImageFormat.Png);
                actualLogo=FindInk(image,Probe(Expected(physicalClient.Size,scale,"logo"),20),baseline?Color.FromArgb(244,246,237):panel.BackColor,52);
                actualTrack=FindInk(image,Probe(Expected(physicalClient.Size,scale,"track"),20),panel.BackColor);
                actualLabel=FindInk(image,Probe(Expected(physicalClient.Size,scale,"label"),20),panel.BackColor);
            }
            Rectangle visibleLogo=Rectangle.Round(ExpectedInk(Expected(physicalClient.Size,scale,"logo")));
            visibleLogo.Offset(-20,-20);visibleLogo.Intersect(new Rectangle(Point.Empty,screen.Size));
            Check(Math.Abs(actualLogo.Width-visibleLogo.Width)<=2,"visible portion of real logo scales with actual monitor DPI");
            Check(Math.Abs(actualTrack.Width-260*scale)<=2,"real native track scales with actual monitor DPI");
            Check(actualLabel.Height>=FullLabelHeight("正在准备阅读界面…",scale,(int)dpi)-2,"real native status retains the complete glyph height");
            Evidence.Add(new{kind="native-real-window",dpi=dpi,panelDeviceDpi=panel.DeviceDpi,panelWindowDpi=GetDpiForWindow(panel.Handle),scale=scale,png=path,client=Rect(panel.ClientRectangle),physicalClient=Rect(physicalClient),screen=Rect(screen),edgeInsetPhysicalPixels=20,visibleLogo=Rect(actualLogo),statusInk=Rect(actualLabel),trackInk=Rect(actualTrack),capture="CopyFromScreen of Win32 physical client rect inset20 after opaque sheet verification",note="actual monitor DPI; no OS scaling changed"});
            form.Close();
        }
        await Task.CompletedTask;
    }
    private static bool ScreenIsOpaque(Rectangle screen,Color background) {
        using(var image=new Bitmap(screen.Width,screen.Height))using(var graphics=Graphics.FromImage(image)) {
            graphics.CopyFromScreen(screen.Location,Point.Empty,screen.Size);
            foreach(Point point in new[]{new Point(screen.Width/2,screen.Height/4),new Point(screen.Width/2,screen.Height*3/4)}) {
                Color value=image.GetPixel(point.X,point.Y);
                if(Math.Abs(value.R-background.R)+Math.Abs(value.G-background.G)+Math.Abs(value.B-background.B)>6)return false;
            }
            return true;
        }
    }
    private static Dictionary<string,object> Object(object value) { return (Dictionary<string,object>)value; }
    private static double Number(Dictionary<string,object> value,string key) { return Convert.ToDouble(value[key]); }
    private static async Task HTML(string resources,string index,string output) {
        string web=Path.Combine(output,"html-static-web");
        CopyArtwork(resources,web);
        // Baseline references its older logo: copy only that image, not application data.
        string oldLogo=Path.Combine(resources,"branding","malo-logo-rounded.png");if(baseline && File.Exists(oldLogo))File.Copy(oldLogo,Path.Combine(web,"branding","malo-logo-rounded.png"),true);
        string favicon=Path.Combine(resources,"favicon.ico");if(File.Exists(favicon))File.Copy(favicon,Path.Combine(web,"favicon.ico"),true);
        string source=Regex.Replace(File.ReadAllText(index),"<script\\b(?=[^>]*type=[\"']module[\"'])[^>]*>[\\s\\S]*?</script>","",RegexOptions.IgnoreCase);
        File.WriteAllText(Path.Combine(web,"index.html"),source,new UTF8Encoding(false));
        using(var form=new Form())using(var view=new WebView2{Dock=DockStyle.Fill}) {
            form.ShowInTaskbar=false;form.StartPosition=FormStartPosition.CenterScreen;form.ClientSize=new Size(960,600);form.Text="Malo startup layout fixture";
            form.Controls.Add(view);form.Show();
            var environment=await CoreWebView2Environment.CreateAsync(null,Path.Combine(output,"html-isolated-profile"));
            await view.EnsureCoreWebView2Async(environment);
            view.CoreWebView2.SetVirtualHostNameToFolderMapping("startup-layout.local",web,CoreWebView2HostResourceAccessKind.DenyCors);
            foreach(int dpi in new[]{96,144,192})await HTMLCase(view,form,output,dpi,960,600,"zh-CN",null,"cn");
            await HTMLCase(view,form,output,192,480,360,"en",null,"en-narrow");
            await HTMLCase(view,form,output,192,480,360,"en","Restoring your library and preparing the reading workspace…","en-wrap");
            if (!baseline) {
                await HTMLCase(view,form,output,96,1440,925,"zh-CN",null,"07b-light");
                await HTMLCase(view,form,output,96,1440,925,"zh-CN",null,"07b-dark",true);
            }
            form.Close();
        }
    }
    private static async Task HTMLCase(WebView2 view,Form form,string output,int dpi,int width,int height,string locale,string custom,string suffix,bool dark=false) {
        double scale=dpi/96d;form.ClientSize=new Size((int)(width*scale),(int)(height*scale));
        await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Emulation.setDeviceMetricsOverride",Json.Serialize(new{width=width,height=height,deviceScaleFactor=scale,mobile=false}));
        // A settled native handoff keeps layout snapshots independent of animation timing.
        string bootstrap=await view.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync("window.__maloNativeStartup={host:true,theme:'"+(dark?"dark":"light")+"',locale:'"+locale+"',pending:true,progress:.42,originMs:Date.now()-2000};");
        var navigation=new TaskCompletionSource<bool>();EventHandler<CoreWebView2NavigationCompletedEventArgs> completed=(sender,args)=>navigation.TrySetResult(args.IsSuccess);
        view.CoreWebView2.NavigationCompleted+=completed;
        try{view.CoreWebView2.Navigate("https://startup-layout.local/index.html");if(!await navigation.Task)throw new Exception("HTML fixture navigation failed.");}
        finally{view.CoreWebView2.NavigationCompleted-=completed;view.CoreWebView2.RemoveScriptToExecuteOnDocumentCreated(bootstrap);}
        if(locale=="en")await view.CoreWebView2.ExecuteScriptAsync("document.documentElement.lang='en';document.getElementById('startup-label').textContent="+Json.Serialize(custom??"Preparing the reading workspace…")+";");
        await view.CoreWebView2.ExecuteScriptAsync("document.querySelector('.startup-fill').style.transition='none';document.querySelector('.startup-fill').style.transform='scaleX(.42)';window.__layoutFrames=false;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__layoutFrames=true));");
        string ready=baseline?"document.querySelector('.startup-logo').complete && document.querySelector('.startup-logo').naturalWidth>0":
            "[...document.querySelectorAll('#startup-shell img')].filter(img=>img.complete && img.naturalWidth>0).length===3";
        await Wait(async()=>await view.CoreWebView2.ExecuteScriptAsync("window.__layoutFrames===true && "+ready)=="true","HTML frames and artwork");
        string raw=await view.CoreWebView2.ExecuteScriptAsync("(()=>{const r=s=>{const e=document.querySelector(s),b=e.getBoundingClientRect(),c=getComputedStyle(e);return{x:b.x,y:b.y,width:b.width,height:b.height,fontSize:c.fontSize,lineHeight:c.lineHeight,color:c.color,scrollHeight:e.scrollHeight,clientHeight:e.clientHeight,text:e.textContent,src:e.getAttribute('src')}};return{viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},card:r('.startup-card'),logo:r('.startup-logo'),track:r('.startup-track'),fill:r('.startup-fill'),label:r('#startup-label')}})()");
        Dictionary<string,object> data=Object(Json.DeserializeObject(raw)),card=Object(data["card"]),logo=Object(data["logo"]),track=Object(data["track"]),fill=Object(data["fill"]),label=Object(data["label"]);
        Dictionary<string,object> viewport=Object(data["viewport"]);
        Check(Number(viewport,"width")==width && Number(viewport,"height")==height && Math.Abs(Number(viewport,"dpr")-scale)<.001,"HTML fixture reports requested viewport/device scale: "+dpi+" "+suffix);
        var viewportSize=new Size(width,height);
        foreach(var key in new[]{"paper","logo","track","label"}) {
            var expected=Expected(viewportSize,1,key);
            // The HTML status uses natural line height. The long English case wraps.
            if (!baseline && key=="label" && custom==null) expected.Height=21;
            var measured=key=="paper"?card:key=="logo"?logo:key=="track"?track:label;
            Check(Math.Abs(Number(measured,"x")-expected.X)<.1 && Math.Abs(Number(measured,"y")-expected.Y)<.1 &&
                  Math.Abs(Number(measured,"width")-expected.Width)<.1 && Math.Abs(Number(measured,"height")-expected.Height)<.1,
                  "HTML "+key+" matches the native target geometry: "+dpi+" "+suffix);
        }
        Check(Math.Abs(Number(fill,"width")-Number(track,"width")*.42)<.1,"HTML fill matches the native interface milestone: "+dpi+" "+suffix);
        Check((string)label["fontSize"]=="14px" && (string)label["lineHeight"]=="21px" && Number(label,"height")<=42 && Number(label,"scrollHeight")<=Number(label,"clientHeight"),"HTML status fits at most two 14px/21px lines: "+dpi+" "+suffix);
        string path=Path.Combine(output,"html-"+dpi+"-"+suffix+".png");using(var stream=File.Create(path))await view.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,stream);
        using(var image=new Bitmap(path)) {
            if (!baseline) {
                Check(image.Width==form.ClientSize.Width && image.Height==form.ClientSize.Height,"WebView2 capture matches client size: "+suffix);
                CheckArtwork(image,dark,"WebView2 "+dpi+" "+suffix);
            }
            Evidence.Add(new{kind="html-WebView2",dpi=dpi,emulatedScale=scale,physicalWidth=image.Width,physicalHeight=image.Height,sample=suffix,png=path,geometry=data,capture="CoreWebView2 CapturePreview actual rendered content",note="CDP viewport/device scale emulation, not changed OS DPI"});
        }
    }
    private static async Task Run(string resources,string index,string output,bool offscreenOnly) {
        foreach(int dpi in new[]{96,144,192})NativeOffscreen(resources,output,dpi,960,600,"正在准备阅读界面…","cn");
        NativeOffscreen(resources,output,192,480,360,"Preparing the reading workspace…","en-narrow");
        NativeOffscreen(resources,output,192,480,360,"Restoring your library and preparing the reading workspace…","en-wrap");
        NativeOffscreen(resources,output,144,960,600,"正在准备阅读界面…","cn-dark",true);
        if (!baseline) {
            var frequency=typeof(StartupFeedbackPanel).GetMethod("DisplayFrequency",BindingFlags.Static|BindingFlags.NonPublic);
            foreach (uint hz in new uint[]{0,1,60,144,165,240,1000,1001,1200}) {
                uint actual=(uint)frequency.Invoke(null,new object[]{true,hz});
                Check(actual==(hz>1?hz:60u),"display mode preserves reported frequency or uses default for "+hz);
            }
            Check((uint)frequency.Invoke(null,new object[]{false,120u})==60u,"unavailable display settings fall back safely");
            NativeOffscreen(resources,output,96,1440,925,"正在准备阅读界面…","07b-light");
            NativeOffscreen(resources,output,96,1440,925,"正在准备阅读界面…","07b-dark",true);
        }
        if(offscreenOnly)return;
        await ActualNative(resources,output);await HTML(resources,index,output);
    }
    [STAThread]
    public static void Main(string[] args) {
        try{SetProcessDpiAwarenessContext(new IntPtr(-4));}catch{}
        Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
        string resources=Path.GetFullPath(args[0]),index=Path.GetFullPath(args[1]),output=Path.GetFullPath(args[2]);baseline=args[3]=="baseline";Directory.CreateDirectory(output);
        using(var watchdog=new System.Threading.Timer(delegate{Console.Error.WriteLine("Startup layout watchdog expired.");Environment.Exit(1);},null,180000,System.Threading.Timeout.Infinite)) {
            var context=new ApplicationContext();EventHandler start=null;
            bool nativeOnly=args.Length>4 && args[4]=="native-only";
            start=async delegate{Application.Idle-=start;try{if(nativeOnly)await ActualNative(resources,output);else await Run(resources,index,output,args.Length>4 && args[4]=="offscreen-only");}catch(Exception error){Failures.Add(error.ToString());Console.Error.WriteLine(error);}finally{
                if(baseline && !nativeOnly && Regressions.Count==0)Failures.Add("The saved baseline did not reproduce a layout regression; inspect the evidence before claiming reproduction.");
                File.WriteAllText(Path.Combine(output,"evidence.json"),Json.Serialize(new{variant=baseline?"baseline2.11.4":"current",evidence=Evidence,failures=Failures,baselineRegressions=Regressions,boundaries="offscreen DPI and CDP emulation are separate from actual monitor DPI; fixture snapshots do not prove every startup frame"}),new UTF8Encoding(false));
                if(Failures.Count>0)Environment.ExitCode=1;context.ExitThread();}};
            Application.Idle+=start;Application.Run(context);
        }
    }
}
