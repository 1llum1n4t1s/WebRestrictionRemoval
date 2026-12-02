#nullable enable
using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.ExceptionServices;

namespace Kagayoi.Tests
{
    // 外部のテストフレームワークを足さず、PowerShell の Add-Type で読み込める最小の実行器。
    // 失敗は最後にまとめて例外にし、1件目で止めない。skip は理由を必ず表示する。
    public sealed class CaseRunner
    {
        private readonly string label;
        private readonly List<string> failures = new List<string>();
        private readonly List<string> skipped = new List<string>();
        private int passed;
        public CaseRunner(string label) { this.label = label; }

        public void Case(string name, Action body)
        {
            try { body(); passed++; }
            catch (Exception failure) { failures.Add(name + ": " + failure.GetType().Name + ": " + failure.Message); }
        }

        public void Skip(string name, string reason) { skipped.Add(name + " (" + reason + ")"); }

        public void Finish()
        {
            Console.WriteLine(label + ": " + passed + " passed, " + skipped.Count + " skipped, " + failures.Count + " failed");
            foreach (string item in skipped) Console.WriteLine("  SKIP " + item);
            if (failures.Count > 0)
                throw new InvalidOperationException(label + " failed:\n" + string.Join("\n", failures.Select(item => "  FAIL " + item)));
        }

        public static void Equal<T>(T expected, T actual, string what = "value")
        {
            if (!EqualityComparer<T>.Default.Equals(expected, actual))
                throw new InvalidOperationException(what + " expected <" + expected + "> but was <" + actual + ">");
        }

        public static void True(bool condition, string what)
        {
            if (!condition) throw new InvalidOperationException("expected true: " + what);
        }

        // 例外の型と、メッセージ全体を比べる。例外が出なければ失敗。
        public static TException Throws<TException>(Action action, string? expectedMessage = null) where TException : Exception
        {
            try { action(); }
            catch (TException failure)
            {
                if (expectedMessage != null) Equal(expectedMessage, failure.Message, "exception message");
                return failure;
            }
            throw new InvalidOperationException("expected " + typeof(TException).Name + " but nothing was thrown");
        }

        // リフレクション経由の呼び出しで、元の例外をそのまま投げ直す。
        public static object? Invoke(Type type, string method, params object?[] arguments)
        {
            MethodInfo target = type.GetMethod(method, BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic)
                ?? throw new MissingMethodException(type.FullName, method);
            try { return target.Invoke(null, arguments); }
            catch (TargetInvocationException failure) { ExceptionDispatchInfo.Capture(failure.InnerException!).Throw(); throw; }
        }
    }
}
