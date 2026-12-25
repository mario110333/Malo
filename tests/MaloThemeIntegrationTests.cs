using System;
using System.IO;
using System.Drawing;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;

internal static class MaloThemeIntegrationTests {
    static Type formType;
    static int checks;
    static BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
    static void Check(bool value, string name) { if (!value) throw new Exception(name); checks++; Console.WriteLine("PASS: " + name); }
    static async Task Wait(Func<Task<bool>> predicate, string name) {
        int start=Environment.TickCount;
        while(!await predicate()) { if(Environment.TickCount-start>45000) throw new Exception("Timeout: "+name); await Task.Delay(100); }
    }
    static Task<string> JS(WebView2 view, string script) { return view.ExecuteScriptAsync(script); }
    static Task WaitJS(WebView2 view,string script,string name) { return Wait(async()=>view.CoreWebView2!=null && await JS(view,script)=="true",name); }
    const string Menu = ".malo-brand button[aria-label=Malo][aria-haspopup=menu]";
    const string Settings = "dialog.settings-window[open]";
    const string Follow = Settings+" input[role=switch][aria-label=跟随系统]";
    static async Task Click(WebView2 view,string selector) {
        string target = "document.querySelector('"+selector+"')";
        await WaitJS(view, "(()=>{const b="+target+";return !!b?.offsetWidth && !b.disabled && !b.closest('[inert],[aria-disabled=true]');})()", "active "+selector);
        Check(await JS(view, "(()=>{"+target+".click();return true;})()")=="true", "UI action "+selector);
    }
    static async Task Appearance(WebView2 view) {
        await Click(view,Menu);
        await Click(view,".malo-brand [role=menu]:popover-open button[role=menuitem][aria-label=设置]");
        await Click(view,Settings+" .settings-nav button[aria-label=外观]");
        await WaitJS(view,"document.querySelector('"+Settings+"')?.dataset.settingsPage==='外观'","appearance open");
    }
    static async Task CloseSettings(WebView2 view) {
        await Click(view,Settings+" button[aria-label=关闭设置]");
        await WaitJS(view,"!document.querySelector('"+Settings+"') && document.querySelector('main.reader-shell')?.dataset.storageState==='saved'","settings closed and saved");
    }
    static async Task CheckPalette(Form form,WebView2 view,string id,bool follow) {
        bool dark=id=="dark";
        string mode=(follow ? "system " : "manual ")+id;
        string enabled=follow ? "true" : "false";
        await WaitJS(view,"document.querySelector('main.reader-shell')?.dataset.theme==='"+id+"' && document.querySelector('"+Follow+"')?.checked==="+enabled,"frontend "+mode);
        await Wait(()=>Task.FromResult((string)formType.GetField("theme",flags).GetValue(form)==id &&
            (bool)formType.GetField("followSystemTheme",flags).GetValue(form)==follow),"native theme protocol "+mode);
        Color color=dark ? Color.FromArgb(28,28,29) : Color.White;
        Check(form.BackColor.ToArgb()==color.ToArgb() && view.DefaultBackgroundColor.ToArgb()==color.ToArgb(),"native and WebView background "+mode);
        var scheme=follow ? CoreWebView2PreferredColorScheme.Auto : dark ? CoreWebView2PreferredColorScheme.Dark : CoreWebView2PreferredColorScheme.Light;
        Check(view.CoreWebView2.Profile.PreferredColorScheme==scheme,"WebView system controls "+mode);
        string paper=dark ? "rgb(28, 28, 29)" : "rgb(255, 255, 255)";
        string heading=dark ? "rgb(242, 240, 235)" : "rgb(23, 31, 31)";
        string sea=dark ? "rgb(145, 201, 192)" : "rgb(61, 121, 117)";
        Check(await JS(view,"(()=>{const d=document.querySelector('"+Settings+"');"+
            "return d.querySelectorAll('button.theme-sample').length===2 && d.querySelectorAll('.theme-sample[aria-pressed=true]').length===1 && "+
            "d.querySelector('.sample-"+id+"').getAttribute('aria-pressed')==='true' && "+
            "document.querySelector('"+Follow+"').getAttribute('aria-checked')==='"+enabled+"' && "+
            "getComputedStyle(document.querySelector('.malo-paper')).backgroundColor==='"+paper+"';})()")=="true","two choices, switch and reading surface "+mode);
        Check(await JS(view,"(()=>{const h=document.querySelector('"+Menu+" .malo-wordmark');"+
            "const compact=!!h.closest('.reader-shell[data-collapsed=true]:not([data-overlay=true])');"+
            "const paths=Array.from(h.querySelectorAll('path'));return (h.getBoundingClientRect().width>0)===!compact && "+
            "h.getAttribute('viewBox')==='0 -15 310 136' && getComputedStyle(h).fillRule==='evenodd' && paths.length===4 && "+
            "paths.every((p,i)=>getComputedStyle(p).fill===(i===2?'"+sea+"':'"+heading+"'));})()")=="true","H wordmark "+mode);
    }
    static async Task Run(Form form,WebView2 view,string evidence) {
        await WaitJS(view,"document.querySelector('main.reader-shell')?.dataset.storageState==='saved' && document.querySelector('article h1')?.textContent.includes('Malo native')","production frontend ready");
        await WaitJS(view,"document.querySelector('"+Menu+" img.brand-logo')?.naturalWidth>0","production logo load");
        Check(await JS(view,"document.title==='Malo · 马洛' && document.querySelectorAll('"+Menu+"').length===1 && document.querySelectorAll('"+Menu+" img.brand-logo').length===1")=="true","production title and one accessible Malo menu");
        await Appearance(view);
        string system=await JS(view,"matchMedia('(prefers-color-scheme: dark)').matches")=="true" ? "dark" : "light";
        await CheckPalette(form,view,system,true);
        // End on the opposite palette so that restoring Auto must also repaint the page.
        foreach(string id in new[]{system,system=="dark" ? "light" : "dark"}) {
            await Click(view,Settings+" button.theme-sample[aria-label="+(id=="dark" ? "暗色" : "明亮")+"]");
            await CheckPalette(form,view,id,false);
            await CloseSettings(view);
            await WaitJS(view,"!document.querySelector('main[data-paint-palette]') && !document.querySelector('main').getAnimations().some(a=>a.playState==='running')","settled "+id);
            using(var stream=File.Create(Path.Combine(evidence,id+"-webview.png"))) await view.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,stream);
            await Appearance(view);
        }
        await Click(view,Follow);
        await CheckPalette(form,view,system,true);
        await CloseSettings(view);
        await Appearance(view);
        await CheckPalette(form,view,system,true);
        await Click(view,Settings+" .settings-nav button[aria-label=关于Malo]");
        await WaitJS(view,"!!document.querySelector('"+Settings+" .about-brand')","about Malo");
        Check(await JS(view,"document.querySelector('.about-brand strong').textContent.trim()==='Malo · 马洛' && document.querySelector('.about-developer strong').textContent.trim()==='malioe'")=="true","production developer and IP name");
        await CloseSettings(view);
        File.WriteAllText(Path.Combine(evidence,"runtime.json"),await JS(view,"({runtime:navigator.userAgent,title:document.title,theme:document.querySelector('main').dataset.theme,checks:'actual isolated production WebView2; no user profile'})"));
    }
    [STAThread] public static int Main(string[] args) {
        Application.EnableVisualStyles();
        string exe=Path.GetFullPath(args[0]),root=Path.GetFullPath(args[1]),evidence=Path.GetFullPath(args[2]);
        Directory.CreateDirectory(root);Directory.CreateDirectory(evidence);
        string doc=Path.Combine(root,"native.md");File.WriteAllText(doc,"# Malo native\n\nOriginal logo, H wordmark and both color palettes.\n\nA quiet reading surface.");
        formType=Assembly.LoadFrom(exe).GetType("ReaderForm");
        var ctor=Array.Find(formType.GetConstructors(flags),c=>c.GetParameters().Length==4);
        Form form=(Form)ctor.Invoke(new object[]{new[]{doc},Path.Combine(root,"profile"),Path.Combine(Path.GetDirectoryName(exe),"app"),false});
        form.ShowInTaskbar=false;form.Opacity=0;form.StartPosition=FormStartPosition.Manual;form.Location=new Point(-20000,-20000);form.Size=new Size(1452,912);
        WebView2 view=(WebView2)formType.GetField("view",flags).GetValue(form);
        var context=new ApplicationContext();int status=0;
        form.Shown+=async delegate { try { await Run(form,view,evidence);Console.WriteLine("ALL PASS: "+checks+" production WebView2 checks"); } catch(Exception e) {Console.Error.WriteLine(e);status=1;} finally {form.Dispose();context.ExitThread();} };
        EventHandler show=null;show=delegate{Application.Idle-=show;form.Show();};Application.Idle+=show;
        using(var watchdog=new System.Threading.Timer(delegate{Environment.Exit(1);},null,180000,System.Threading.Timeout.Infinite))Application.Run(context);
        return status;
    }
}
