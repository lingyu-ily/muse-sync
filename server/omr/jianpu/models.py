from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal, Optional


@dataclass
class DetectedNoteAtom:
    """Single recognized digit/rest/accidental/dash/tie/barline token with normalized coordinates."""
    kind: Literal["note", "rest", "dash", "barline", "repeat_start", "repeat_end", "repeat_both", "double_bar", "tie"]
    x: float
    y: float
    w: float
    h: float
    degree: int = 0  # 1..7 for note, 0 for rest
    accidental: str = ""  # "", "#", "b", "="
    octave_offset: int = 0  # -2..+2
    underlines: int = 0  # 0..3
    dots: int = 0  # 0..2
    tie_out: bool = False
    chord_degrees: list[tuple[int, str, int]] = field(default_factory=list)  # stacked chord (degree, acc, oct)
    confidence: float = 1.0


@dataclass
class MusicRow:
    """A horizontal melody/accompaniment line of Jianpu tokens."""
    y_center: float
    y_top: float
    y_bottom: float
    x_left: float
    x_right: float
    atoms: list[DetectedNoteAtom] = field(default_factory=list)
    hand: Literal["single", "rh", "lh"] = "single"
    system_group: int = -1
    inline_key: Optional[str] = None
    inline_time: Optional[str] = None
    inline_tempo: Optional[int] = None


@dataclass
class PageHeaderHints:
    title: Optional[str] = None
    key: Optional[str] = None
    time_sig: Optional[str] = None
    tempo: Optional[int] = None


@dataclass
class PageExtraction:
    page_index: int
    source_kind: Literal["vector", "raster"]
    width: float
    height: float
    header: PageHeaderHints = field(default_factory=PageHeaderHints)
    rows: list[MusicRow] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
