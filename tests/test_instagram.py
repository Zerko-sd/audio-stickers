"""Link checks for api/instagram.py (no network). Run: python -m unittest tests/test_instagram.py"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "api"))
from instagram import Problem, clean_link  # noqa: E402


class CleanLink(unittest.TestCase):
    def test_accepts_reel_and_post_links(self):
        for link in ["https://www.instagram.com/reel/DfhyUf-vhkA/", "https://instagram.com/reels/DfhyUf-vhkA",
                     "https://www.instagram.com/nasa/reel/DfhyUf-vhkA/?igsh=abc", "https://m.instagram.com/p/C1tTGOMOfZ5/",
                     "https://www.instagram.com/tv/C1tTGOMOfZ5/"]:
            self.assertTrue(clean_link(link).startswith("https://www.instagram.com/"), link)

    def test_drops_query_and_forces_https(self):
        self.assertEqual(clean_link("http://instagram.com/reel/abc_DEF-1/?utm=x"),
                         "https://www.instagram.com/reel/abc_DEF-1/")

    def test_rejects_other_hosts_and_pages(self):
        for link in ["https://example.com/reel/abc/", "https://instagram.com.evil.net/reel/abc/",
                     "https://www.instagram.com/nasa/", "file:///etc/passwd", "not a link",
                     "https://user@169.254.169.254/reel/abc/"]:
            with self.assertRaises(Problem, msg=link):
                clean_link(link)


if __name__ == "__main__":
    unittest.main()
