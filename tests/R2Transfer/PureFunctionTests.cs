#nullable enable
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using Kagayoi.R2;
using Kagayoi.Tests;

namespace Kagayoi.R2.Tests
{
    // R2Transfer.Core.cs の通信・実環境不要の関数を、1テスト1例で直接検証する。
    // 一時フォルダーは利用者が指定した検証出力（root）の中だけに作り、削除はしない。
    public static class PureFunctions
    {
        private const string Timestamp = "20261104T120000Z", AccessKey = "TESTACCESS", SecretKey = "example-secret";
        private const string RequestPath = "/b/k";

        private static string Message(string phase, string code) { return "R2 transfer stopped: phase=" + phase + " code=" + code; }

        public static void Run(string root)
        {
            var runner = new CaseRunner("R2 pure function checks");
            Directory.CreateDirectory(root);
            MatchCases(runner);
            SafeFailureCases(runner);
            AuthorizationCases(runner);
            RelativePathCases(runner);
            NoLinksCases(runner, root);
            EnumerateFilesCases(runner, root);
            ArtifactFilesCases(runner, root);
            runner.Finish();
        }

        // ---- 補助 ----
        private static string Sandbox(string root, string name) { return Directory.CreateDirectory(Path.Combine(root, name)).FullName; }

        private static string Touch(string directory, string relative)
        {
            string full = Path.Combine(directory, relative.Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(full)!);
            File.WriteAllText(full, "x");
            return full;
        }

        // Windows は junction（管理者権限不要）、それ以外は symlink。
        private static void MakeLink(string link, string target)
        {
            if (!OperatingSystem.IsWindows()) { Directory.CreateSymbolicLink(link, target); return; }
            var start = new ProcessStartInfo("cmd.exe") { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true };
            foreach (string argument in new[] { "/d", "/c", "mklink", "/J", link, target }) start.ArgumentList.Add(argument);
            using (Process process = Process.Start(start)!)
            {
                process.StandardOutput.ReadToEnd(); process.StandardError.ReadToEnd(); process.WaitForExit();
                if (process.ExitCode != 0) throw new InvalidOperationException("mklink failed");
            }
        }

        private static bool PrivateMatch(string? value, string expression)
            => (bool)CaseRunner.Invoke(typeof(Transfer), "Match", value, expression)!;

        private static string Listing(IEnumerable<Transfer.ArtifactFile> files) { return string.Join("|", files.Select(file => file.RelativePath)); }

        private static string Listing(string root, IEnumerable<FileInfo> files)
            => string.Join("|", files.Select(file => Path.GetRelativePath(root, file.FullName).Replace('\\', '/')).OrderBy(item => item, StringComparer.Ordinal));

        private static IEnumerable<FileInfo> Enumerate(string root)
            => (IEnumerable<FileInfo>)CaseRunner.Invoke(typeof(Transfer), "EnumerateFiles", root)!;

        private static Transfer.ArtifactFile[] Select(string baseDirectory, params string[] paths) { return Transfer.ArtifactFiles(paths, baseDirectory); }

        // ---- Match ----
        private static void MatchCases(CaseRunner runner)
        {
            runner.Case("Match_ANullValue", () => CaseRunner.Equal(false, PrivateMatch(null, "[a-c]+")));
            runner.Case("Match_AWholeMatch", () => CaseRunner.Equal(true, PrivateMatch("abc", "[a-c]+")));
            runner.Case("Match_AMatchOnlyAtTheStart", () => CaseRunner.Equal(false, PrivateMatch("abcx", "[a-c]+")));
            runner.Case("Match_AMatchOnlyAtTheEnd", () => CaseRunner.Equal(false, PrivateMatch("xabc", "[a-c]+")));
            runner.Case("Match_ATrailingNewline", () => CaseRunner.Equal(false, PrivateMatch("abc\n", "[a-c]+")));
            runner.Case("Match_AnEmptyValueForAStarPattern", () => CaseRunner.Equal(true, PrivateMatch("", "[a-c]*")));
            runner.Case("Match_AnEmptyValueForAPlusPattern", () => CaseRunner.Equal(false, PrivateMatch("", "[a-c]+")));
            runner.Case("Match_AnUppercaseValueForALowercasePattern", () => CaseRunner.Equal(false, PrivateMatch("ABC", "[a-c]+")));
            runner.Case("Match_AnAlternationThatMatchesTheSecondBranch", () => CaseRunner.Equal(true, PrivateMatch("bc", "a|bc")));
            runner.Case("Match_AnAlternationWithATrailingExtra", () => CaseRunner.Equal(false, PrivateMatch("bcx", "a|bc")));
        }

        // ---- SafeFailure ----
        private static InvalidOperationException Flagged(string message)
        {
            var failure = new InvalidOperationException(message);
            failure.Data["R2DistributionSafe"] = true;
            return failure;
        }

        private static void SafeFailureCases(CaseRunner runner)
        {
            runner.Case("SafeFailure_AFailureKeepsPhaseAndCode", () =>
            {
                InvalidOperationException result = Transfer.SafeFailure(Transfer.Failure("put", "http-rejected"));
                CaseRunner.Equal(Message("put", "http-rejected"), result.Message);
                CaseRunner.Equal(true, Equals(result.Data["R2DistributionSafe"], true), "result is marked safe");
            });
            runner.Case("SafeFailure_APhaseOverride", () =>
                CaseRunner.Equal(Message("credentials", "http-rejected"), Transfer.SafeFailure(Transfer.Failure("put", "http-rejected"), "credentials").Message));
            runner.Case("SafeFailure_AFailureWithAStatus", () =>
                CaseRunner.Equal(Message("put", "http-rejected") + " httpStatus=403", Transfer.SafeFailure(Transfer.Failure("put", "http-rejected", 403)).Message));
            runner.Case("SafeFailure_TheLowestStatus100", () =>
                CaseRunner.Equal(Message("put", "http-rejected") + " httpStatus=100", Transfer.SafeFailure(Transfer.Failure("put", "http-rejected", 100)).Message));
            runner.Case("SafeFailure_TheHighestStatus599", () =>
                CaseRunner.Equal(Message("put", "http-rejected") + " httpStatus=599", Transfer.SafeFailure(Transfer.Failure("put", "http-rejected", 599)).Message));
            runner.Case("SafeFailure_AStatusAbove599IsDropped", () =>
                CaseRunner.Equal(Message("artifact", "operation-failed"), Transfer.SafeFailure(Transfer.Failure("put", "http-rejected", 600)).Message));
            runner.Case("SafeFailure_AStatusBelow100IsDropped", () =>
                CaseRunner.Equal(Message("artifact", "operation-failed"), Transfer.SafeFailure(Transfer.Failure("put", "http-rejected", 99)).Message));
            runner.Case("SafeFailure_AFailureInsideAnotherException", () =>
                CaseRunner.Equal(Message("verify", "body-mismatch"),
                    Transfer.SafeFailure(new Exception("outer", Transfer.Failure("verify", "body-mismatch"))).Message));
            runner.Case("SafeFailure_AWrappedFailureWithAPhaseOverride", () =>
                CaseRunner.Equal(Message("credentials", "body-mismatch"),
                    Transfer.SafeFailure(new Exception("outer", Transfer.Failure("verify", "body-mismatch")), "credentials").Message));
            runner.Case("SafeFailure_TwoFailuresTheOuterWins", () =>
            {
                var outer = new InvalidOperationException(Message("put", "first-code"), Transfer.Failure("get", "second-code"));
                outer.Data["R2DistributionSafe"] = true;
                CaseRunner.Equal(Message("put", "first-code"), Transfer.SafeFailure(outer).Message);
            });
            runner.Case("SafeFailure_APlainException", () =>
                CaseRunner.Equal(Message("artifact", "operation-failed"), Transfer.SafeFailure(new Exception("SECRET-VALUE")).Message));
            runner.Case("SafeFailure_APlainExceptionWithAPhaseOverride", () =>
                CaseRunner.Equal(Message("verify", "operation-failed"), Transfer.SafeFailure(new Exception("SECRET-VALUE"), "verify").Message));
            runner.Case("SafeFailure_AMessageThatLooksSafeButHasNoMark", () =>
                CaseRunner.Equal(Message("artifact", "operation-failed"),
                    Transfer.SafeFailure(new InvalidOperationException(Message("put", "http-rejected"))).Message));
            runner.Case("SafeFailure_AMarkedMessageWithATrailingExtra", () =>
                CaseRunner.Equal(Message("artifact", "operation-failed"), Transfer.SafeFailure(Flagged(Message("put", "http-rejected") + " SECRET-VALUE")).Message));
            runner.Case("SafeFailure_AMarkedMessageWithUppercaseCode", () =>
                CaseRunner.Equal(Message("artifact", "operation-failed"), Transfer.SafeFailure(Flagged("R2 transfer stopped: phase=put code=HTTP")).Message));
        }

        // ---- Authorization ----
        // region を渡さない呼び出しで、既定の region の挙動を確かめる。
        private static string Sign(IDictionary<string, string?> headers, string secret = SecretKey, string? region = null, string timestamp = Timestamp)
        {
            var copy = new Dictionary<string, object?>(StringComparer.Ordinal);
            foreach (var entry in headers) copy[entry.Key] = entry.Value;
            return region == null
                ? Transfer.Authorization("GET", RequestPath, copy, Transfer.EmptyHash, timestamp, AccessKey, secret)
                : Transfer.Authorization("GET", RequestPath, copy, Transfer.EmptyHash, timestamp, AccessKey, secret, region);
        }

        private static Dictionary<string, string?> HostAndDate()
            => new Dictionary<string, string?> { ["Host"] = "h.example", ["X-Amz-Date"] = Timestamp };

        private static void AuthorizationCases(CaseRunner runner)
        {
            // 期待値は Bun の crypto で独立に導出した固定値（SigV4。method=GET, path=/b/k, 時刻=20261104T120000Z, access=TESTACCESS, secret=example-secret）。
            const string defaultRegion = "AWS4-HMAC-SHA256 Credential=TESTACCESS/20261104/auto/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=8c606709e30c7ba57eb870e5fed54f961b068b86030c98f375c2dc6d9de0b42e";
            runner.Case("Authorization_TheDefaultRegion", () => CaseRunner.Equal(defaultRegion, Sign(HostAndDate())));
            runner.Case("Authorization_ACustomRegion", () => CaseRunner.Equal(
                "AWS4-HMAC-SHA256 Credential=TESTACCESS/20261104/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=4963b55313a22f9f3d4f9aa718d0bf39978dd45ef847a93be85ef2ecb1fb5005",
                Sign(HostAndDate(), region: "us-east-1")));
            runner.Case("Authorization_ADifferentSecret", () => CaseRunner.Equal(
                "AWS4-HMAC-SHA256 Credential=TESTACCESS/20261104/auto/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=cb086b244afc1de7cfab7248a2ed0f1ec1da0ad08524cb1861908d089d8bc796",
                Sign(HostAndDate(), secret: "other-secret")));
            runner.Case("Authorization_NoHeaders", () => CaseRunner.Equal(
                "AWS4-HMAC-SHA256 Credential=TESTACCESS/20261104/auto/s3/aws4_request, SignedHeaders=, Signature=fd9437f62a8c781c63fe2ed9b60143fedd7c51b2de3c6237c01a59151b23a5cc",
                Sign(new Dictionary<string, string?>())));
            runner.Case("Authorization_HeadersInsertedInTheOtherOrder", () =>
                CaseRunner.Equal(defaultRegion, Sign(new Dictionary<string, string?> { ["X-Amz-Date"] = Timestamp, ["Host"] = "h.example" })));
            runner.Case("Authorization_ANullHeaderValue", () => CaseRunner.Equal(
                "AWS4-HMAC-SHA256 Credential=TESTACCESS/20261104/auto/s3/aws4_request, SignedHeaders=x-test, Signature=9865366f4059b7a264e72b4355444711a817cd9401fc5e37afbf1e95eb6f4bc9",
                Sign(new Dictionary<string, string?> { ["X-Test"] = null })));
            runner.Case("Authorization_RepeatedInnerWhitespace", () => CaseRunner.Equal(
                "AWS4-HMAC-SHA256 Credential=TESTACCESS/20261104/auto/s3/aws4_request, SignedHeaders=x-test, Signature=febd67ac9a0da51c7c78495f9b8f1c5efa3adb9376ae3189e4f3c398bf384489",
                Sign(new Dictionary<string, string?> { ["X-Test"] = "a \t  b" })));
            runner.Case("Authorization_ANonStringHeaderValue", () =>
            {
                var headers = new Dictionary<string, object?> { ["X-Test"] = 5 };
                CaseRunner.Equal(
                    "AWS4-HMAC-SHA256 Credential=TESTACCESS/20261104/auto/s3/aws4_request, SignedHeaders=x-test, Signature=bcadae3af02bbbdea797ba7c1d6cacd18cd7a46cb1565eee3ad0982784f085b1",
                    Transfer.Authorization("GET", RequestPath, headers, Transfer.EmptyHash, Timestamp, AccessKey, SecretKey));
            });
            runner.Case("Authorization_ATimestampShorterThanTheDate", () =>
                CaseRunner.Throws<ArgumentOutOfRangeException>(() => Sign(HostAndDate(), timestamp: "2026")));
        }

        // ---- AssertRelativePath（既存の TransferTests.cs が覆う 7 件の不正例と 1 件の正常例は除く） ----
        private static void Rejects(CaseRunner runner, string name, string? path)
            => runner.Case("AssertRelativePath_" + name, () =>
                CaseRunner.Throws<InvalidOperationException>(() => Transfer.AssertRelativePath(path!), Message("artifact", "invalid-path")));

        private static void Accepts(CaseRunner runner, string name, string path)
            => runner.Case("AssertRelativePath_" + name, () => Transfer.AssertRelativePath(path));

        private static void RelativePathCases(CaseRunner runner)
        {
            Rejects(runner, "AnEmptyPath", "");
            Rejects(runner, "ANullPath", null);
            Rejects(runner, "ASingleDot", ".");
            Rejects(runner, "ASingleDotInTheMiddle", "a/./b");
            Rejects(runner, "ADoubleDotInTheMiddle", "a/../b");
            Rejects(runner, "ATrailingSlash", "a/");
            Rejects(runner, "AComponentThatEndsInASpace", "a /b");
            Rejects(runner, "ATabCharacter", "a\tb");
            Rejects(runner, "ADeleteCharacter", "a\u007fb");
            Rejects(runner, "ALessThanSign", "a<b");
            Rejects(runner, "AGreaterThanSign", "a>b");
            Rejects(runner, "ADoubleQuote", "a\"b");
            Rejects(runner, "AVerticalBar", "a|b");
            Rejects(runner, "AQuestionMark", "a?b");
            Rejects(runner, "AnAsterisk", "a*b");
            Rejects(runner, "ALowercaseReservedName", "com1.txt");
            Rejects(runner, "TheLastReservedParallelPortName", "LPT9");
            Rejects(runner, "AReservedNameWithoutAnExtension", "NUL");
            Rejects(runner, "AReservedNameWithTwoExtensions", "aux.tar.gz");
            Rejects(runner, "AReservedNameInASubdirectory", "dir/prn");
            Accepts(runner, "AReservedNameAsAPrefixOfALongerWord", "CONSOLE.txt");
            Accepts(runner, "AReservedNameWithADigitZero", "COM0.txt");
            Accepts(runner, "AHiddenFileName", ".gitignore");
            Accepts(runner, "ASpaceInsideAComponent", "a b/c d.txt");
            Accepts(runner, "ALeadingSpace", " a/b");
        }

        // ---- AssertNoLinks ----
        private static void NoLinksCases(CaseRunner runner, string root)
        {
            runner.Case("AssertNoLinks_AnExistingFile", () =>
                Transfer.AssertNoLinks(Touch(Sandbox(root, "nolinks-file"), "f.txt")));
            runner.Case("AssertNoLinks_AnExistingDirectory", () =>
                Transfer.AssertNoLinks(Sandbox(root, "nolinks-dir")));
            runner.Case("AssertNoLinks_AMissingFileInAnExistingDirectory", () =>
                Transfer.AssertNoLinks(Path.Combine(Sandbox(root, "nolinks-missing-file"), "missing.txt")));
            runner.Case("AssertNoLinks_AMissingDirectoryChain", () =>
                Transfer.AssertNoLinks(Path.Combine(Sandbox(root, "nolinks-missing-dir"), "a", "b", "missing.txt")));
            runner.Case("AssertNoLinks_ALinkAsTheLeaf", () =>
            {
                string box = Sandbox(root, "nolinks-leaf"), target = Sandbox(box, "target"), link = Path.Combine(box, "link");
                MakeLink(link, target);
                CaseRunner.Throws<InvalidOperationException>(() => Transfer.AssertNoLinks(link), Message("artifact", "link-rejected"));
            });
            runner.Case("AssertNoLinks_AMissingPathBelowALink", () =>
            {
                string box = Sandbox(root, "nolinks-below"), target = Sandbox(box, "target"), link = Path.Combine(box, "link");
                MakeLink(link, target);
                CaseRunner.Throws<InvalidOperationException>(() => Transfer.AssertNoLinks(Path.Combine(link, "a", "missing.txt")), Message("artifact", "link-rejected"));
            });
        }

        // ---- EnumerateFiles（private。リフレクションで呼ぶ） ----
        private static void EnumerateFilesCases(CaseRunner runner, string root)
        {
            runner.Case("EnumerateFiles_AnEmptyDirectory", () =>
            {
                string box = Sandbox(root, "enum-empty");
                CaseRunner.Equal("", Listing(box, Enumerate(box)));
            });
            runner.Case("EnumerateFiles_FilesDirectlyInTheRoot", () =>
            {
                string box = Sandbox(root, "enum-flat"); Touch(box, "b.txt"); Touch(box, "a.txt");
                CaseRunner.Equal("a.txt|b.txt", Listing(box, Enumerate(box)));
            });
            runner.Case("EnumerateFiles_FilesInNestedDirectories", () =>
            {
                string box = Sandbox(root, "enum-nested"); Touch(box, "top.txt"); Touch(box, "x/y/deep.txt");
                CaseRunner.Equal("top.txt|x/y/deep.txt", Listing(box, Enumerate(box)));
            });
            runner.Case("EnumerateFiles_AnEmptyNestedDirectory", () =>
            {
                string box = Sandbox(root, "enum-empty-nested"); Touch(box, "top.txt"); Directory.CreateDirectory(Path.Combine(box, "empty"));
                CaseRunner.Equal("top.txt", Listing(box, Enumerate(box)));
            });
            runner.Case("EnumerateFiles_ALinkedDirectoryIsNotEntered", () =>
            {
                string box = Sandbox(root, "enum-link"), data = Sandbox(box, "data"), outside = Sandbox(box, "outside");
                Touch(data, "real.txt"); Touch(outside, "hidden.txt");
                MakeLink(Path.Combine(data, "lnk"), outside);
                CaseRunner.Equal("real.txt", Listing(data, Enumerate(data)));
            });
            runner.Case("EnumerateFiles_AMissingRoot", () =>
                CaseRunner.Throws<DirectoryNotFoundException>(() => Enumerate(Path.Combine(root, "enum-does-not-exist")).ToList()));
        }

        // ---- ArtifactFiles（既存が覆う "!" と "[ab]" のパターン拒否は除く） ----
        private static void ArtifactFilesCases(CaseRunner runner, string root)
        {
            runner.Case("ArtifactFiles_AnEmptyPattern", () =>
                CaseRunner.Throws<InvalidOperationException>(() => Transfer.ArtifactFiles(new[] { "" }, root), Message("artifact", "unsupported-pattern")));
            runner.Case("ArtifactFiles_ANullPattern", () =>
                CaseRunner.Throws<InvalidOperationException>(() => Transfer.ArtifactFiles(new string[] { null! }, root), Message("artifact", "unsupported-pattern")));
            runner.Case("ArtifactFiles_NoPaths", () =>
                CaseRunner.Throws<InvalidOperationException>(() => Transfer.ArtifactFiles(new string[0], root), Message("artifact", "empty-input")));
            runner.Case("ArtifactFiles_ASingleFile", () =>
            {
                string box = Sandbox(root, "af-file"); string file = Touch(box, "only.txt");
                Transfer.ArtifactFile[] result = Select(box, file);
                CaseRunner.Equal("only.txt", Listing(result)); CaseRunner.Equal(file, result[0].FullName, "full name");
            });
            runner.Case("ArtifactFiles_ADirectory", () =>
            {
                string box = Sandbox(root, "af-dir"); Touch(box, "top.txt"); Touch(box, "x/deep.txt");
                CaseRunner.Equal("top.txt|x/deep.txt", Listing(Select(box, box)));
            });
            runner.Case("ArtifactFiles_AnEmptyDirectory", () =>
                CaseRunner.Throws<InvalidOperationException>(() => Select(Sandbox(root, "af-empty"), Sandbox(root, "af-empty")), Message("artifact", "empty-input")));
            runner.Case("ArtifactFiles_AMissingFile", () =>
            {
                string box = Sandbox(root, "af-missing");
                CaseRunner.Throws<InvalidOperationException>(() => Select(box, Path.Combine(box, "nope.txt")), Message("artifact", "operation-failed"));
            });
            runner.Case("ArtifactFiles_ARelativePathUsesTheBaseDirectory", () =>
            {
                string box = Sandbox(root, "af-base"); string file = Touch(box, "data/f.txt");
                Transfer.ArtifactFile[] result = Select(box, "data/f.txt");
                CaseRunner.Equal(file, result[0].FullName, "full name");
            });
            runner.Case("ArtifactFiles_TheSameFileTwice", () =>
            {
                string box = Sandbox(root, "af-twice"); string file = Touch(box, "x.txt");
                CaseRunner.Equal("x.txt", Listing(Select(box, file, file)));
            });
            runner.Case("ArtifactFiles_FilesInSiblingDirectories", () =>
            {
                string box = Sandbox(root, "af-siblings"); string one = Touch(box, "a/x.txt"), two = Touch(box, "b/y.txt");
                CaseRunner.Equal("a/x.txt|b/y.txt", Listing(Select(box, one, two)));
            });
            runner.Case("ArtifactFiles_ResultsAreInOrdinalOrder", () =>
            {
                string box = Sandbox(root, "af-order"); Touch(box, "c1.txt"); Touch(box, "B1.txt"); Touch(box, "a1.txt");
                CaseRunner.Equal("B1.txt|a1.txt|c1.txt",Listing(Select(box, box)));
            });
            runner.Case("ArtifactFiles_AStarMatchesOnlyTheTopLevel", () =>
            {
                string box = Sandbox(root, "af-star"); Touch(box, "a.txt"); Touch(box, "b.md"); Touch(box, "sub/c.txt");
                CaseRunner.Equal("a.txt", Listing(Select(box, Path.Combine(box, "*.txt"))));
            });
            runner.Case("ArtifactFiles_ADoubleStarMatchesEveryLevel", () =>
            {
                string box = Sandbox(root, "af-doublestar"); Touch(box, "a.txt"); Touch(box, "sub/b.txt"); Touch(box, "sub/deeper/c.txt");
                CaseRunner.Equal("a.txt|sub/b.txt|sub/deeper/c.txt", Listing(Select(box, Path.Combine(box, "**", "*"))));
            });
            runner.Case("ArtifactFiles_ATrailingDoubleStar", () =>
            {
                string box = Sandbox(root, "af-trailing"); Touch(box, "a.txt"); Touch(box, "sub/b.txt");
                CaseRunner.Equal("a.txt|sub/b.txt", Listing(Select(box, Path.Combine(box, "**"))));
            });
            runner.Case("ArtifactFiles_AQuestionMarkMatchesOneCharacter", () =>
            {
                string box = Sandbox(root, "af-question"); Touch(box, "f1.txt"); Touch(box, "f10.txt");
                CaseRunner.Equal("f1.txt", Listing(Select(box, Path.Combine(box, "f?.txt"))));
            });
            runner.Case("ArtifactFiles_AQuestionMarkDoesNotMatchADirectorySeparator", () =>
            {
                string box = Sandbox(root, "af-question-sep"); Touch(box, "f/x.txt"); Touch(box, "fax.txt");
                CaseRunner.Equal("fax.txt", Listing(Select(box, Path.Combine(box, "f?x.txt"))));
            });
            runner.Case("ArtifactFiles_ADotIsNotAWildcard", () =>
            {
                string box = Sandbox(root, "af-dot"); Touch(box, "a.txt"); Touch(box, "abtxt");
                CaseRunner.Equal("a.txt", Listing(Select(box, Path.Combine(box, "a.t*"))));
            });
            runner.Case("ArtifactFiles_RegexCharactersInANameWithAStar", () =>
            {
                string box = Sandbox(root, "af-regexchars"); Touch(box, "a+b(1).txt"); Touch(box, "other.txt");
                CaseRunner.Equal("a+b(1).txt", Listing(Select(box, Path.Combine(box, "a+b(1)*"))));
            });
            runner.Case("ArtifactFiles_AStarInTheMiddleDirectory", () =>
            {
                string box = Sandbox(root, "af-middle"); Touch(box, "s1/x.txt"); Touch(box, "s1/s2/x.txt"); Touch(box, "x.txt");
                CaseRunner.Equal("s1/x.txt", Listing(Select(box, Path.Combine(box, "*", "x.txt"))));
            });
            runner.Case("ArtifactFiles_AWildcardWithNoMatch", () =>
            {
                string box = Sandbox(root, "af-nomatch"); Touch(box, "a.txt");
                CaseRunner.Throws<InvalidOperationException>(() => Select(box, Path.Combine(box, "*.md")), Message("artifact", "empty-input"));
            });
            runner.Case("ArtifactFiles_AFileBelowALink", () =>
            {
                string box = Sandbox(root, "af-link-file"), target = Sandbox(box, "target"); Touch(target, "f.txt");
                string link = Path.Combine(box, "link"); MakeLink(link, target);
                CaseRunner.Throws<InvalidOperationException>(() => Select(box, Path.Combine(link, "f.txt")), Message("artifact", "link-rejected"));
            });
            runner.Case("ArtifactFiles_AWildcardRootThatIsALink", () =>
            {
                string box = Sandbox(root, "af-link-wild"), target = Sandbox(box, "target"); Touch(target, "f.txt");
                string link = Path.Combine(box, "link"); MakeLink(link, target);
                CaseRunner.Throws<InvalidOperationException>(() => Select(box, Path.Combine(link, "**", "*")), Message("artifact", "link-rejected"));
            });
            runner.Case("ArtifactFiles_ALinkedSubdirectoryIsLeftOut", () =>
            {
                string box = Sandbox(root, "af-link-sub"), data = Sandbox(box, "data"), outside = Sandbox(box, "outside");
                Touch(data, "real.txt"); Touch(outside, "hidden.txt"); MakeLink(Path.Combine(data, "lnk"), outside);
                CaseRunner.Equal("real.txt", Listing(Select(box, data)));
            });
            // 大文字小文字だけが違う 2 件（大文字小文字を区別するファイルシステムだけで作れる）。
            string caseBox = Sandbox(root, "af-case"); Touch(caseBox, "A.txt");
            if (File.Exists(Path.Combine(caseBox, "a.txt")))
                runner.Skip("ArtifactFiles_TwoNamesThatDifferOnlyInCase", "case-insensitive file system cannot hold both names");
            else
                runner.Case("ArtifactFiles_TwoNamesThatDifferOnlyInCase", () =>
                {
                    Touch(caseBox, "a.txt");
                    CaseRunner.Throws<InvalidOperationException>(() => Select(caseBox, caseBox), Message("artifact", "duplicate-path"));
                });
            // 相対パスとして不正な名前のファイル（Windows では作れない）。
            string badBox = Sandbox(root, "af-badname"); bool created;
            try { Touch(badBox, "x<y.txt"); created = true; } catch (Exception) { created = false; }
            if (!created)
                runner.Skip("ArtifactFiles_AFileNameThatIsNotAValidRelativePath", "file system cannot create a name containing '<'");
            else
                runner.Case("ArtifactFiles_AFileNameThatIsNotAValidRelativePath", () =>
                    CaseRunner.Throws<InvalidOperationException>(() => Select(badBox, badBox), Message("artifact", "invalid-path")));
        }
    }
}
