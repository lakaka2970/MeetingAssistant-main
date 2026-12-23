"""P1-1: the sidecar accepts `parameters.hotwords` from run-task and passes it
to the nano engine's own decoder bias.

Why this is a separate test from the TS one: the whole point of the term list
is that it reaches the MODEL, and the hand-off happens in Python. The TS side
can only prove the frame is well-formed.
"""
import inspect
import sys
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parent.parent / "tools"
sys.path.insert(0, str(TOOLS))


class HotwordsTest(unittest.TestCase):
    def test_oneshot_infer_accepts_hotwords(self):
        # importing runs module-level setup but not model loading (lazy)
        import funasr_stream_server as srv

        params = inspect.signature(srv._infer_oneshot).parameters
        self.assertIn("hotwords", params)
        self.assertIsNone(params["hotwords"].default)

    def test_forwards_the_list_to_generate(self):
        import funasr_stream_server as srv

        calls = {}

        class FakeModel:
            def generate(self, **kw):
                calls.update(kw)
                return [{"text": "ok"}]

        class FakeTorch:
            @staticmethod
            def from_numpy(arr):
                return arr

        srv._models["oneshot"] = FakeModel()
        real_import = __import__

        def fake_import(name, *a, **kw):
            if name == "torch":
                return FakeTorch
            return real_import(name, *a, **kw)

        import builtins

        builtins.__import__ = fake_import
        try:
            srv._infer_oneshot(object(), hotwords=["Redis", "NMS"])
        finally:
            builtins.__import__ = real_import
            srv._models["oneshot"] = None

        self.assertEqual(calls["hotwords"], ["Redis", "NMS"])

    def test_empty_list_is_not_forwarded(self):
        # an empty list must be indistinguishable from "no term list", so the
        # model keeps its own default behaviour
        import builtins
        import funasr_stream_server as srv

        calls = {}

        class FakeModel:
            def generate(self, **kw):
                calls.update(kw)
                return [{"text": "ok"}]

        class FakeTorch:
            @staticmethod
            def from_numpy(arr):
                return arr

        srv._models["oneshot"] = FakeModel()
        real_import = builtins.__import__

        def fake_import(name, *a, **kw):
            if name == "torch":
                return FakeTorch
            return real_import(name, *a, **kw)

        builtins.__import__ = fake_import
        try:
            srv._infer_oneshot(object(), hotwords=[])
        finally:
            builtins.__import__ = real_import
            srv._models["oneshot"] = None

        self.assertNotIn("hotwords", calls)


if __name__ == "__main__":
    unittest.main()
