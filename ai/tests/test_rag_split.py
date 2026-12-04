"""The sentence splitter: nothing lost, pieces within size, whole sentences repeated at the seams."""

from ai.rag import tokens
from ai.rag.split import split_sentences

TEXT = " ".join(f"Sentence number {i} says something about clause {i}." for i in range(1, 60))


def test_pieces_fit_and_cover_the_text():
    pieces = split_sentences(TEXT, 100)
    assert len(pieces) > 3 and all(tokens.count(p) <= 100 for p in pieces)
    assert " ".join(pieces) == TEXT
    assert all(p.startswith("Sentence") and p.endswith(".") for p in pieces)


def test_overlap_repeats_whole_sentences():
    pieces = split_sentences(TEXT, 100, overlap=30)
    for a, b in zip(pieces, pieces[1:]):
        first = b.split(". ")[0]
        assert first in a, "the next piece starts with a sentence the last one ended with"
    assert pieces[-1].endswith("clause 59.")


def test_a_sentence_longer_than_a_piece_is_cut_between_words():
    long = "word " * 500
    pieces = split_sentences(long, 50)
    assert all(tokens.count(p) <= 50 and set(p.split()) == {"word"} for p in pieces)
    assert sum(len(p.split()) for p in pieces) == 500
    assert split_sentences("x" * 1000, 50)[0] == "x" * 200
    assert split_sentences("  \n ", 50) == [] and split_sentences("Short.", 50) == ["Short."]
