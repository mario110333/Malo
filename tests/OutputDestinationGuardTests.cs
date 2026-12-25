using System;
using System.IO;
using System.Linq;
internal static class OutputDestinationGuardTests
{
    private static int passed;
    private static void Check(bool condition, string name) { if (!condition) throw new Exception(name); passed++; Console.WriteLine("PASS: " + name); }
    private static bool Refuses(string path, string[] roots, string code) {
        try { using (var held = OutputDestinationGuard.Open(path, roots)) {} return false; }
        catch (DocumentFileError error) { return error.Code == code && error.OutputOutcome == "not-committed"; }
    }
    public static int Main(string[] args) {
        string root = Path.GetFullPath(args[0]); Directory.CreateDirectory(root);
        try {
            string profile=Path.Combine(root,"profile"), program=Path.Combine(root,"program"), outputs=Path.Combine(root,"outputs");
            Directory.CreateDirectory(profile);Directory.CreateDirectory(program);Directory.CreateDirectory(outputs);
            string[] reserved={profile,program};
            if(args.Length>1 && args[1]=="junction") {
                Check(Refuses(Path.Combine(root,"alias","new.pdf"),reserved,"export-location-unsupported"),"actual directory junction to profile is refused before staging");
                Check(!File.Exists(Path.Combine(profile,"new.pdf")),"junction refusal leaves internal data untouched");
            } else {
                string fresh=Path.Combine(outputs,"fresh.md"), prepared=Path.Combine(outputs,"prepared.tmp");
                using(var lease=OutputDestinationGuard.Open(fresh,reserved)) {
                    File.WriteAllText(prepared,"exact-new-output");
                    DocumentExports.CommitPreparedFile(prepared,new ExportTargetVersion(fresh,null),lease.ValidateNewTarget);
                    Check(File.ReadAllText(fresh)=="exact-new-output","normal new file commits exact prepared bytes");
                    bool blocked=false;try{Directory.Move(outputs,outputs+"-moved");}catch(IOException){blocked=true;}
                    Check(blocked,"destination directory is pinned while output owns its lease");
                }
                Directory.Move(outputs,outputs+"-released");outputs+="-released";
                Check(Directory.Exists(outputs),"destination directory lease releases naturally");
                string existing=Path.Combine(outputs,"existing.pdf");File.WriteAllText(existing,"unique-original");
                Check(Refuses(existing,reserved,"export-new-name")&&File.ReadAllText(existing)=="unique-original","incomplete source knowledge never replaces an existing file");
                Check(Refuses(Path.Combine(profile,"new.pdf"),reserved,"export-location-unsupported")&&!File.Exists(Path.Combine(profile,"new.pdf")),"profile target refused before any staging file");
                Check(Refuses(Path.Combine(program,"new.docx"),reserved,"export-location-unsupported")&&!File.Exists(Path.Combine(program,"new.docx")),"program resource target refused before any staging file");
                Check(Refuses(Path.Combine(outputs,"missing-parent","new.pdf"),reserved,"export-location-unsupported"),"unknown parent is not treated as an empty destination");
                Check(Refuses(Path.Combine(outputs,"new.pdf:stream"),reserved,"export-location-unsupported"),"alternate data stream target refused");
                string race=Path.Combine(outputs,"late.pdf"), staged=Path.Combine(outputs,"late.tmp");
                using(var lease=OutputDestinationGuard.Open(race,reserved)) {
                    File.WriteAllText(staged,"prepared");var expected=DocumentExports.CaptureTargetVersion(race);File.WriteAllText(race,"external-create");
                    bool rejected=false;try{DocumentExports.CommitPreparedFile(staged,expected,lease.ValidateNewTarget);}catch(DocumentFileError error){rejected=error.OutputOutcome=="not-committed";}
                    Check(rejected && File.ReadAllText(race)=="external-create" && File.ReadAllText(staged)=="prepared","target created after selection retains both competing and prepared files");
                }
                using(var lease=OutputDestinationGuard.Open(Path.Combine(outputs,"last-window.pdf"),reserved)) {
                    string last=lease.Destination, input=Path.Combine(outputs,"last.tmp");File.WriteAllText(input,"prepared-last");
                    bool rejected=false;try{DocumentExports.CommitPreparedFile(input,new ExportTargetVersion(last,null),()=>{lease.ValidateNewTarget();File.WriteAllText(last,"last-window-create");});}catch(DocumentFileError error){rejected=error.OutputOutcome=="not-committed";}
                    Check(rejected&&File.ReadAllText(last)=="last-window-create"&&File.ReadAllText(input)=="prepared-last","nonoverwriting Move refuses target appearing after final validation");
                }
                Directory.Move(profile,profile+"-released");Directory.Move(program,program+"-released");
                Check(Directory.Exists(profile+"-released")&&Directory.Exists(program+"-released"),"failed preflight releases every identity handle");
            }
            Console.WriteLine("ALL PASS: "+passed+" destination protection checks");return 0;
        }catch(Exception error){Console.Error.WriteLine(error);return 1;}
    }
}
