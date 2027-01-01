from __future__ import annotations

from typing import Any

from .models import DetectedNoteAtom, MusicRow, PageExtraction


def _format_pitch(degree: int, accidental: str, octave_offset: int) -> str:
    if degree == 0:
        return "0"
    oct_str = "'" * octave_offset if octave_offset > 0 else "," * (-octave_offset)
    return f"{accidental}{degree}{oct_str}"


def _format_atom(atom: DetectedNoteAtom) -> str:
    if atom.kind == "barline":
        return "|"
    if atom.kind == "double_bar":
        return "||"
    if atom.kind == "repeat_start":
        return "||:"
    if atom.kind == "repeat_end":
        return ":||"
    if atom.kind == "repeat_both":
        return ":||:"
    if atom.kind == "dash":
        return "-"
    if atom.kind == "tie":
        return "~"

    under_str = "_" * max(0, min(3, atom.underlines))
    dot_str = "." * max(0, min(2, atom.dots))

    if atom.kind == "rest":
        body = f"0{under_str}{dot_str}"
    elif atom.chord_degrees and len(atom.chord_degrees) > 1:
        inner = " ".join(_format_pitch(d, a, o) for d, a, o in atom.chord_degrees)
        body = f"({inner}){under_str}{dot_str}"
    else:
        body = f"{_format_pitch(atom.degree, atom.accidental, atom.octave_offset)}{under_str}{dot_str}"

    if atom.tie_out:
        return f"{body} ~"
    return body


def _serialize_row_bars(row: MusicRow) -> str:
    tokens: list[str] = []
    bar_kinds = {"barline", "double_bar", "repeat_start", "repeat_end", "repeat_both"}

    for atom in row.atoms:
        tok = _format_atom(atom)
        # Avoid consecutive duplicate bare barlines
        if atom.kind in bar_kinds and tokens and tokens[-1] == "|":
            if tok != "|":
                tokens[-1] = tok
            continue
        tokens.append(tok)

    if not tokens:
        return ""

    # Ensure leading and trailing barlines for clean readable measures
    if tokens[0] not in {"|", "||", "||:", ":||", ":||:"}:
        tokens.insert(0, "|")
    if tokens[-1] not in {"|", "||", "||:", ":||", ":||:"}:
        tokens.append("|")

    return " ".join(tokens)


def build_jianpu_ir(pages: list[PageExtraction], fallback_title: str) -> dict[str, Any]:
    """
    Combines extracted rows across all pages into canonical Muse-Sync Jianpu Text IR
    plus metadata summary and user-facing diagnostic warnings.
    """
    title = fallback_title
    key = "1=C"
    time_sig = "4/4"
    bpm = 120
    key_detected = False
    time_detected = False
    warnings: list[str] = []

    for p in pages:
        warnings.extend(p.warnings)
        if p.header.title and title == fallback_title:
            title = p.header.title
        if p.header.key and not key_detected:
            key = p.header.key
            key_detected = True
        if p.header.time_sig and not time_detected:
            time_sig = p.header.time_sig
            time_detected = True
        if p.header.tempo and bpm == 120:
            bpm = p.header.tempo

    if not key_detected:
        warnings.append("未偵測到明確調號（1=X），預設為 1=C，可在快速校正中修改")
    if not time_detected:
        warnings.append("未偵測到明確拍號，預設為 4/4，可在快速校正中修改")

    all_rows: list[MusicRow] = []
    for p in pages:
        all_rows.extend(p.rows)

    has_two_hands = any(r.hand in {"rh", "lh"} for r in all_rows)

    lines: list[str] = [
        f"title: {title}",
        f"key: {key}",
        f"time: {time_sig}",
        f"tempo: {bpm}",
        "",
    ]

    idx = 0
    while idx < len(all_rows):
        row = all_rows[idx]

        # Emit inline mid-song modulation / time / tempo directives
        directives: list[str] = []
        if row.inline_key:
            directives.append(f"[key: {row.inline_key}]")
        if row.inline_time:
            directives.append(f"[time: {row.inline_time}]")
        if row.inline_tempo:
            directives.append(f"[tempo: {row.inline_tempo}]")
        if directives:
            lines.append(" ".join(directives))

        if row.hand == "rh" and idx + 1 < len(all_rows) and all_rows[idx + 1].hand == "lh":
            rh_str = _serialize_row_bars(row)
            lh_str = _serialize_row_bars(all_rows[idx + 1])
            if rh_str:
                lines.append(f"RH: {rh_str}")
            if lh_str:
                lines.append(f"LH: {lh_str}")
            lines.append("")
            idx += 2
            continue

        row_str = _serialize_row_bars(row)
        if row_str:
            if has_two_hands:
                prefix = "LH: " if row.hand == "lh" else "RH: "
                lines.append(f"{prefix}{row_str}")
            else:
                lines.append(row_str)
        idx += 1

    jianpu_text = "\n".join(lines).strip() + "\n"

    return {
        "title": title,
        "key": key,
        "timeSignature": time_sig,
        "bpm": bpm,
        "trackCount": 2 if has_two_hands else 1,
        "jianpuText": jianpu_text,
        "warnings": list(dict.fromkeys(warnings))[:8],
    }
