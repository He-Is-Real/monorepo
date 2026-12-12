"""recognise.py's own steps, without the models: how tokens become words and words segments.

    python3 -m unittest discover -s apps/media-worker/recogniser -p 'test_*.py'

CI runs it before building the image (.github/workflows/media-recogniser.yml). Plain Python: the
model libraries are imported only when recognising, so none is needed here.
"""

import unittest

from recognise import tokens_to_words, words_to_segments

SEP = "▁"


def text_of(tokens, offset=0.0, end=10.0):
    starts = [i * 0.1 for i in range(len(tokens))]
    return " ".join(w[2] for w in tokens_to_words(tokens, starts, offset, end))


class TokensToWords(unittest.TestCase):
    def test_a_leading_space_starts_a_word(self):
        self.assertEqual(text_of([f"{SEP}Hello", ",", f"{SEP}wor", "ld", "."]), "Hello, world.")

    def test_a_standalone_separator_keeps_the_word_boundary(self):
        # The pinned vocabulary has a standalone separator (token 7863); onnx-asr gives it as " ".
        self.assertEqual(text_of([" a", " ", "t", "e", "s", "t", "."]), "a test.")
        self.assertEqual(text_of([f"{SEP}a", SEP, "test"]), "a test")

    def test_a_trailing_space_ends_a_word(self):
        self.assertEqual(text_of(["the ", "end"]), "the end")

    def test_separators_at_the_start_or_end_add_no_word(self):
        self.assertEqual(text_of([" ", SEP, "Hi", " "]), "Hi")
        self.assertEqual(text_of([" "]), "")

    def test_an_empty_token_is_no_boundary(self):
        self.assertEqual(text_of(["ab", "", "c"]), "abc")

    def test_the_first_token_of_a_segment_starts_a_word_without_a_space(self):
        words = tokens_to_words(["he", "llo"], [0.0, 0.1], 5.0, 6.0)
        self.assertEqual([w[2] for w in words], ["hello"])
        self.assertAlmostEqual(words[0][0], 5.0)

    def test_times_are_from_the_file_start_and_a_word_ends_before_the_next(self):
        words = tokens_to_words([f"{SEP}one", f"{SEP}two"], [0.0, 2.0], 10.0, 13.0)
        self.assertEqual([w[0] for w in words], [10.0, 12.0])
        self.assertAlmostEqual(words[0][1], 10.6)  # at most 0.6 s after its last token
        self.assertAlmostEqual(words[1][1], 12.6)


class WordsToSegments(unittest.TestCase):
    def test_a_sentence_end_starts_a_new_segment(self):
        words = [[0.0, 0.4, "Hello."], [0.5, 0.9, "This"], [1.0, 1.3, "is."]]
        self.assertEqual(
            [s["text"] for s in words_to_segments(words)], ["Hello.", "This is."]
        )

    def test_a_long_silence_starts_a_new_segment(self):
        words = [[0.0, 0.4, "and"], [2.0, 2.4, "then"]]
        self.assertEqual([s["text"] for s in words_to_segments(words)], ["and", "then"])

    def test_no_segment_is_over_84_characters(self):
        words = [[i * 0.1, i * 0.1 + 0.05, "word"] for i in range(40)]
        segments = words_to_segments(words)
        self.assertTrue(all(len(s["text"]) <= 84 for s in segments))
        self.assertEqual(" ".join(s["text"] for s in segments), " ".join(["word"] * 40))

    def test_no_words_no_segments(self):
        self.assertEqual(words_to_segments([]), [])


if __name__ == "__main__":
    unittest.main()
