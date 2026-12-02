#nullable enable
using System;
using System.Collections;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using Kagayoi.Tests;

namespace Kagayoi.Publishers.Tests
{
    // CwsPublisher.cs と Publish-Amo.cs の通信を伴わない private 関数を、リフレクションで直接検証する。
    // 検証対象の型（Publisher）は Run.ps1 が名前空間を置換してコンパイルし、渡す。
    public static class PublisherPure
    {
        public static void Run(Type cws, Type amo)
        {
            var runner = new CaseRunner("Publisher pure function checks");
            CompareVersionsCases(runner, cws);
            ReadRevisionsCases(runner, cws);
            TruthyCases(runner, amo);
            runner.Finish();
        }

        // ---- CompareVersions ----
        private static int Compare(Type cws, string left, string right)
            => (int)CaseRunner.Invoke(cws, "CompareVersions", left, right)!;

        private static void Versions(CaseRunner runner, Type cws, string name, string left, string right, int expected)
            => runner.Case("CompareVersions_" + name, () => CaseRunner.Equal(expected, Compare(cws, left, right)));

        private static void CompareVersionsCases(CaseRunner runner, Type cws)
        {
            Versions(runner, cws, "TwoEqualVersions", "1.2.3", "1.2.3", 0);
            Versions(runner, cws, "ASmallerLastComponent", "1.2.3", "1.2.4", -1);
            Versions(runner, cws, "ALargerLastComponent", "1.2.4", "1.2.3", 1);
            Versions(runner, cws, "TheFirstComponentDecides", "2.0.0", "1.99.99", 1);
            Versions(runner, cws, "ANumericNotTextualOrder", "1.10", "1.9", 1);
            Versions(runner, cws, "ALeftVersionWithMissingPartsEqualToZeros", "1.2", "1.2.0.0", 0);
            Versions(runner, cws, "ARightVersionWithMissingPartsEqualToZeros", "1.2.0.0", "1.2", 0);
            Versions(runner, cws, "AShorterVersionBelowALongerOne", "1.2", "1.2.1", -1);
            Versions(runner, cws, "ALongerVersionAboveAShorterOne", "1.2.1", "1.2", 1);
            Versions(runner, cws, "ASingleComponent", "5", "6", -1);
            Versions(runner, cws, "LeadingZeros", "1.02", "1.2", 0);
            Versions(runner, cws, "TheLargestComponent", "2147483647", "2147483646", 1);
            runner.Case("CompareVersions_AComponentAboveTheLargest", () => CaseRunner.Throws<OverflowException>(() => Compare(cws, "2147483648", "1")));
            runner.Case("CompareVersions_ANonNumericComponent", () => CaseRunner.Throws<FormatException>(() => Compare(cws, "1.a", "1.0")));
            runner.Case("CompareVersions_AnEmptyVersion", () => CaseRunner.Throws<FormatException>(() => Compare(cws, "", "1.0")));
        }

        // ---- ReadRevisions ----
        // 結果の Revision（private 入れ子型）を "STATE:v1,v2;STATE:v3" の形にまとめる。
        private static string Read(Type cws, string json, bool allowUnpublishedItem = false)
        {
            using (JsonDocument document = JsonDocument.Parse(json))
            {
                var result = (IList)CaseRunner.Invoke(cws, "ReadRevisions", document.RootElement.Clone(), allowUnpublishedItem, "upload")!;
                return string.Join(";", result.Cast<object>().Select(item =>
                    (string)item.GetType().GetField("State")!.GetValue(item)! + ":"
                    + string.Join(",", (System.Collections.Generic.List<string>)item.GetType().GetField("Versions")!.GetValue(item)!)));
            }
        }

        private const string Invalid = "CWS revision status is invalid; upload stopped";
        private const string UnknownChannel = "CWS channel version is unknown; upload stopped";
        private const string UnknownStatus = "CWS revision status is unknown; upload stopped. A confirmed first-time item requires AllowUnpublishedItem.";

        private static string Revision(string state, string channels)
            => "{\"state\":\"" + state + "\",\"distributionChannels\":" + channels + "}";

        private static void ReadRevisionsCases(CaseRunner runner, Type cws)
        {
            runner.Case("ReadRevisions_PublishedAndSubmitted", () => CaseRunner.Equal("PUBLISHED:1.0.0;PENDING_REVIEW:1.1.0",
                Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[{\"crxVersion\":\"1.0.0\"}]")
                    + ",\"submittedItemRevisionStatus\":" + Revision("PENDING_REVIEW", "[{\"crxVersion\":\"1.1.0\"}]") + "}")));
            runner.Case("ReadRevisions_OnlyPublished", () => CaseRunner.Equal("PUBLISHED:1.0.0",
                Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[{\"crxVersion\":\"1.0.0\"}]") + "}")));
            runner.Case("ReadRevisions_OnlySubmitted", () => CaseRunner.Equal("STAGED:2.0",
                Read(cws, "{\"submittedItemRevisionStatus\":" + Revision("STAGED", "[{\"crxVersion\":\"2.0\"}]") + "}")));
            runner.Case("ReadRevisions_ANullPublishedAndAValidSubmitted", () => CaseRunner.Equal("STAGED:2.0",
                Read(cws, "{\"publishedItemRevisionStatus\":null,\"submittedItemRevisionStatus\":" + Revision("STAGED", "[{\"crxVersion\":\"2.0\"}]") + "}")));
            runner.Case("ReadRevisions_NoRevisionAndAFirstTimeItemIsNotAllowed", () =>
                CaseRunner.Throws<InvalidOperationException>(() => Read(cws, "{}"), UnknownStatus));
            runner.Case("ReadRevisions_BothRevisionsNullAndAFirstTimeItemIsNotAllowed", () =>
                CaseRunner.Throws<InvalidOperationException>(() => Read(cws, "{\"publishedItemRevisionStatus\":null,\"submittedItemRevisionStatus\":null}"), UnknownStatus));
            runner.Case("ReadRevisions_NoRevisionAndAFirstTimeItemIsAllowed", () => CaseRunner.Equal("", Read(cws, "{}", true)));
            runner.Case("ReadRevisions_AnInvalidRevisionIsNotExcusedByAllowUnpublishedItem", () =>
                CaseRunner.Throws<InvalidOperationException>(() => Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("DRAFT", "[{\"crxVersion\":\"1.0\"}]") + "}", true), Invalid));
            foreach (string state in new[] { "PUBLISHED", "PUBLISHED_TO_TESTERS", "PENDING_REVIEW", "STAGED", "REJECTED", "CANCELLED" })
                runner.Case("ReadRevisions_TheState" + state.Replace("_", ""), () => CaseRunner.Equal(state + ":1.0",
                    Read(cws, "{\"publishedItemRevisionStatus\":" + Revision(state, "[{\"crxVersion\":\"1.0\"}]") + "}")));
            runner.Case("ReadRevisions_ALowercaseState", () => CaseRunner.Equal("published:1.0",
                Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("published", "[{\"crxVersion\":\"1.0\"}]") + "}")));
            runner.Case("ReadRevisions_AnUnknownState", () => CaseRunner.Throws<InvalidOperationException>(
                () => Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("DRAFT", "[{\"crxVersion\":\"1.0\"}]") + "}"), Invalid));
            runner.Case("ReadRevisions_AMissingState", () => CaseRunner.Throws<InvalidOperationException>(
                () => Read(cws, "{\"publishedItemRevisionStatus\":{\"distributionChannels\":[{\"crxVersion\":\"1.0\"}]}}"), Invalid));
            runner.Case("ReadRevisions_ANumericState", () => CaseRunner.Throws<InvalidOperationException>(
                () => Read(cws, "{\"publishedItemRevisionStatus\":{\"state\":1,\"distributionChannels\":[{\"crxVersion\":\"1.0\"}]}}"), Invalid));
            runner.Case("ReadRevisions_MissingChannels", () => CaseRunner.Throws<InvalidOperationException>(
                () => Read(cws, "{\"publishedItemRevisionStatus\":{\"state\":\"PUBLISHED\"}}"), Invalid));
            runner.Case("ReadRevisions_ChannelsThatAreNotAnArray", () => CaseRunner.Throws<InvalidOperationException>(
                () => Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "{\"crxVersion\":\"1.0\"}") + "}"), Invalid));
            runner.Case("ReadRevisions_AnEmptyChannelList", () => CaseRunner.Throws<InvalidOperationException>(
                () => Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[]") + "}"), Invalid));
            runner.Case("ReadRevisions_AnInvalidSubmittedRevisionAfterAValidPublishedOne", () => CaseRunner.Throws<InvalidOperationException>(
                () => Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[{\"crxVersion\":\"1.0\"}]")
                    + ",\"submittedItemRevisionStatus\":" + Revision("DRAFT", "[{\"crxVersion\":\"1.1\"}]") + "}"), Invalid));
            runner.Case("ReadRevisions_SeveralChannels", () => CaseRunner.Equal("PUBLISHED:1.0,1.0.1",
                Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[{\"crxVersion\":\"1.0\"},{\"crxVersion\":\"1.0.1\"}]") + "}")));
            runner.Case("ReadRevisions_AOneComponentVersion", () => CaseRunner.Equal("PUBLISHED:7",
                Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[{\"crxVersion\":\"7\"}]") + "}")));
            runner.Case("ReadRevisions_AFourComponentVersion", () => CaseRunner.Equal("PUBLISHED:1.2.3.4",
                Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[{\"crxVersion\":\"1.2.3.4\"}]") + "}")));
            runner.Case("ReadRevisions_AFiveComponentVersion", () => CaseRunner.Throws<InvalidOperationException>(
                () => Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[{\"crxVersion\":\"1.2.3.4.5\"}]") + "}"), UnknownChannel));
            runner.Case("ReadRevisions_AVersionWithAPrefix", () => CaseRunner.Throws<InvalidOperationException>(
                () => Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[{\"crxVersion\":\"v1.0\"}]") + "}"), UnknownChannel));
            runner.Case("ReadRevisions_AVersionWithATrailingDot", () => CaseRunner.Throws<InvalidOperationException>(
                () => Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[{\"crxVersion\":\"1.\"}]") + "}"), UnknownChannel));
            runner.Case("ReadRevisions_AnEmptyVersion", () => CaseRunner.Throws<InvalidOperationException>(
                () => Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[{\"crxVersion\":\"\"}]") + "}"), UnknownChannel));
            runner.Case("ReadRevisions_AMissingVersion", () => CaseRunner.Throws<InvalidOperationException>(
                () => Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[{}]") + "}"), UnknownChannel));
            runner.Case("ReadRevisions_ANumericVersion", () => CaseRunner.Throws<InvalidOperationException>(
                () => Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[{\"crxVersion\":1}]") + "}"), UnknownChannel));
            // 現状: \d が全角・アラビア数字も通すため、検証を抜けた後の CompareVersions が FormatException になる。
            runner.Case("ReadRevisions_AnArabicIndicDigitVersion_Today_PassesTheCheck", () => CaseRunner.Equal("PUBLISHED:\u0661.0",
                Read(cws, "{\"publishedItemRevisionStatus\":" + Revision("PUBLISHED", "[{\"crxVersion\":\"\\u0661.0\"}]") + "}")));
            runner.Skip("ReadRevisions_AnArabicIndicDigitVersion_ShouldBeRejected",
                "bug: Regex \\d accepts non-ASCII digits, so the version passes validation but CompareVersions throws FormatException; should be [0-9]");
        }

        // ---- Truthy（Publish-Amo.cs） ----
        private static void Truth(CaseRunner runner, Type amo, string name, string? json, bool expected)
            => runner.Case("Truthy_" + name, () => CaseRunner.Equal(expected, (bool)CaseRunner.Invoke(amo, "Truthy", json == null ? null : JsonNode.Parse(json))!));

        private static void TruthyCases(CaseRunner runner, Type amo)
        {
            runner.Case("Truthy_ANullNode", () => CaseRunner.Equal(false, (bool)CaseRunner.Invoke(amo, "Truthy", new object?[] { null })!));
            Truth(runner, amo, "AJsonNull", "null", false);
            Truth(runner, amo, "AnEmptyString", "\"\"", false);
            Truth(runner, amo, "ASingleSpace", "\" \"", true);
            Truth(runner, amo, "AText", "\"license\"", true);
            Truth(runner, amo, "TheTextFalse", "\"false\"", true);
            Truth(runner, amo, "TheBooleanTrue", "true", true);
            Truth(runner, amo, "TheBooleanFalse", "false", false);
            Truth(runner, amo, "TheNumberZero", "0", false);
            Truth(runner, amo, "TheNumberOne", "1", true);
            Truth(runner, amo, "ANegativeNumber", "-1", true);
            Truth(runner, amo, "AFraction", "1.5", true);
            Truth(runner, amo, "AnEmptyObject", "{}", true);
            Truth(runner, amo, "AnEmptyArray", "[]", true);
            // 現状: 小数の 0.0 は long にならず、どの分岐にも入らないため真になる（空文字・0・false は偽）。
            Truth(runner, amo, "ADecimalZero_Today", "0.0", true);
        }
    }
}
