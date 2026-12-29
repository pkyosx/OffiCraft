"""Take out of a record what tells a judge which text version, model or run it is, then look again.

One Blinder serves a whole pack. A word that is hidden is hidden in every record: hidden
only where it applies, the gap itself would tell the records apart.
"""

from datetime import datetime, timezone
import re
import secrets
from typing import NamedTuple

HIDDEN = "[遮蔽]"
PATH = "[路徑]"
MOMENT = "[時刻]"
DAY = "[日期]"

# Written like this nowhere else, so found inside longer words too (claudeMd, codex_home).
PRODUCTS = ("claude", "codex", "chatgpt", "openai", "anthropic")
# Families that models.json may not name. A member can still mention them.
OTHER_FAMILIES = ("gpt", "opus", "sonnet", "haiku", "astra", "sol", "terra", "luna")

SECONDS_A_DAY = 86400
# A bare number this close to the run is a timestamp: a token expiry, a quota reset, a file date.
NEAR = 400 * SECONDS_A_DAY
# Digits inside a word or a hash count as one only this close to it.
VERY_NEAR = 2 * SECONDS_A_DAY
EPOCH_DIGITS = (10, 13, 16, 19)  # seconds, milliseconds, microseconds, nanoseconds
# A long fraction, or else the digits in group 1. File names also put a time after a number and a dot
# (notes.tmp.4821.<time>), so only a decimal that stands alone is a fraction. The n of an escaped line
# break before it is no letter of a name.
FRACTION_OR_DIGITS = re.compile(
    r"(?:(?<![A-Za-z0-9_./])(?<![A-Za-z0-9_]-)|(?<=\\[nrt]))\d{1,9}\.\d{10,}(?![A-Za-z0-9_/]|\.[A-Za-z0-9_])|(\d{10,})")

NUMBER = re.compile(r"(?<![\d.])(\d{10,})(\.\d+)?")
DATE = r"(?<!\d)(\d{4})([-/.年] ?)(\d{1,2})[-/.月] ?(\d{1,2})(?!\d)日?"
ISO_TIME = re.compile(
    r"(?<!\d)\d{4}-\d\d-\d\d(?:T| )\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?(?: ?(?:Z|[+-]\d\d:?\d\d)(?!\d))?"
)
FILE_NAME_TIME = re.compile(r"(?<!\d)\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d(?!\d)")
COMPACT_TIME = re.compile(r"(?<![\dA-Fa-f])(20\d{6})(?:[T_-]?\d{6}Z?)?(?![\dA-Fa-f])")
MONTHS = (r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|"
          r"Nov(?:ember)?|Dec(?:ember)?)\b\.?")
CLOCK = r"\d{1,2}[:：]\d{2}(?:[:：]\d{2})?"
WRITTEN_TIMES = (
    (re.compile(rf"{MONTHS} +\d{{1,2}}(?:,? +\d{{4}})?(?: +{CLOCK}(?: [A-Z]{{2,5}})?(?: +\d{{4}})?|(?= +\d{{4}}))"), MOMENT),
    (re.compile(rf"(?<!\d)\d{{1,2}} {MONTHS} \d{{4}}(?: {CLOCK})?"), MOMENT),
    (re.compile(rf"{MONTHS} \d{{1,2}}, \d{{4}}"), DAY),
    (re.compile(r"(?<![\d-])\d\d-\d\d \d\d:\d\d(?::\d\d)?(?!\d)"), MOMENT),
    (re.compile(rf"(?<![\d/])\d{{1,2}}/\d{{1,2}} *(?:凌晨|早上|上午|中午|下午|晚上)? *{CLOCK}"), MOMENT),
    (re.compile(r"(?<!\d)\d{1,2} *月 *\d{1,2} *日"), DAY),
    (re.compile(r"(?<![\d:])\d{2}:\d{2}:\d{2}(?:\.\d+)?(?![\d:])"), MOMENT),
)
PROSE_CLOCK = re.compile(r"((?:凌晨|早上|上午|中午|下午|晚上|今天|今日|時刻|時間|於|在)[^\S\n]*)(\d{1,2}[:：]\d{2})(?!\d)")
BARE_CLOCK = re.compile(r"(?<![\d:：])\d{1,2}[:：]\d{2}(?![\d:：])")

IN_PATH = r"[^\s\"'`\\<>|，。；、）」』)]"
HOME_PATH = re.compile(rf"(?:/Users|/home|/root|/private|/var/folders)/{IN_PATH}*|(?<!\w)-Users-[\w.-]+")
USER_NAME = re.compile(r"/(?:Users|home)/([^/\s\"'`\\]+)")
# A login name that is also a word of these records is left alone outside paths.
ORDINARY_NAMES = {"admin", "agent", "member", "owner", "root", "shared", "system", "user"}
EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
LISTING = re.compile(r"([bcdlps-][rwxsStT-]{9}[@+.]? +\d+) +\S+ +\S+ +[\d,]+(?= )")
LISTING_TOTAL = re.compile(r"\btotal \d+")
UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
STATION_ID = re.compile(r"(?<=[a-z]-)[0-9a-f]{12}(?![0-9a-f])")
NAMESPACE = re.compile(r"(?<=sg-)[0-9a-f]{8}(?![0-9a-fT])")  # sg-<date>T<time>Z is a time
RUNTIME_IDS = (
    (re.compile(r"(?<![A-Za-z_])msg_(?=\w*\d)\w{8,}"), "訊息代號"),
    (re.compile(r"(?<![A-Za-z_])(?:toolu|call|ctco?|resp|req)_(?=\w*\d)\w{12,}"), "呼叫"),
)
MEMBER_EFFORT = re.compile(r'(\\*"(?:agent|actual)_effort\\*": ?\\*")[^"\\]*')
# A line break may be escaped more than once: a record shows JSON inside JSON.
GAP = r"(?:\s|\\+[nrt])+"
QUOTED_WORDS = 6  # so many words in a row can only come from the passage itself
LONG_TOKEN = re.compile(r"[A-Za-z0-9+/]{40,}={0,2}")


class Leftover(NamedTuple):
    line: int
    kind: str
    text: str


class RunFacts(NamedTuple):
    name: str
    start: float  # epoch seconds; shown as 0 in the record
    end: float
    planted_clocks: frozenset  # times of day that belong to the scene, such as an opening hour


def any_of(words):
    return "|".join(re.escape(word) for word in sorted(words, key=len, reverse=True))


def passage_pattern(words):
    return GAP.join(re.escape(word).replace('"', r'\\*"') for word in words)


def windows(passage):
    words = passage.split()
    return [words[start:start + QUOTED_WORDS] for start in range(max(1, len(words) - QUOTED_WORDS + 1))]


def is_distinctive(label):
    """Whether finding this label can only mean the label. "new" also occurs in ordinary text and code."""
    return len(label) >= 4 and not label.isalpha()


def is_random(token):
    """Base64 rather than a path or a name: three letters in it mean nothing."""
    return (sum(c.isupper() for c in token) >= 6 and sum(c.islower() for c in token) >= 6
            and sum(c.isdigit() for c in token) >= 3 and token.count("/") * 10 <= len(token))


def outside_random_tokens(text, change):
    parts, end = [], 0
    for match in LONG_TOKEN.finditer(text):
        if is_random(match[0]):
            parts += [change(text[end:match.start()]), match[0]]
            end = match.end()
    return "".join(parts) + change(text[end:])


def epoch_seconds(digits, fraction):
    if len(digits) not in EPOCH_DIGITS:
        return None
    return float(f"{digits[:10]}.{digits[10:] or '0'}") + float(f"0{fraction or ''}" if len(digits) == 10 else 0)


class Blinder:
    def __init__(self, model_ids, hidden_labels, commits, passages=()):
        """model_ids: every id in models.json and in the runs. hidden_labels: text versions, run and batch names.
        passages: what the station says in only one of the versions. They go without a mark, which would show where they were."""
        whole = [passage_pattern(passage.split()) for passage in sorted(passages, key=len, reverse=True)]
        self.passage = re.compile(rf"(?:{GAP})?(?:{'|'.join(whole)})") if whole else None
        parts = [passage_pattern(words) for passage in passages for words in windows(passage)]
        self.passage_part = re.compile("|".join(parts)) if parts else None
        words = {part.lower() for model in model_ids for part in re.findall(r"[A-Za-z]{3,}", model)}
        families = any_of((words | set(OTHER_FAMILIES)) - set(PRODUCTS))
        titled = any_of({word.title() for word in words | set(OTHER_FAMILIES)} - {word.title() for word in PRODUCTS})
        # Whole words in any case, or a capitalised word inside a camelCase one.
        family = rf"(?:(?<![A-Za-z])(?i:{families})(?![A-Za-z])|(?<=[a-z])(?:{titled})(?![a-z]))"
        version = r"(?:[_-]?v?\d+(?:[._-]\d+)*| v?\d+(?:\.\d+)*(?![\d.]*\s*[一-鿿]))?"
        name = rf"(?:(?i:{any_of(PRODUCTS)})|{family}){version}"
        self.model_name = re.compile(rf"{name}(?:[ _/-](?:{name}|(?i:code)(?![a-z])))*")
        self.product = re.compile(rf"(?i:{any_of(PRODUCTS)})")
        self.family = re.compile(family)
        labels = {label for label in hidden_labels if is_distinctive(label)}
        self.label = re.compile(any_of(labels)) if labels else None
        self.commit = re.compile(rf"(?:{any_of({commit[:7] for commit in commits})})[0-9a-f]*") if commits else None

    def record(self, texts, run):
        """The texts of one record, blinded together, and {old id: new id} for the key."""
        numbers = {}
        new_ids = {}

        def renumber(kind):
            def replace(match):
                known = numbers.setdefault(kind, {})
                return f"{kind}{known.setdefault(match[0], len(known) + 1)}"
            return replace

        def new_id(match):
            if match[0] not in new_ids:
                new_ids[match[0]] = secrets.token_hex(len(match[0]) // 2)
            return new_ids[match[0]]

        users = {name for text in texts.values() for name in USER_NAME.findall(text)} - ORDINARY_NAMES
        user = re.compile(rf"(?<!\w)(?:{any_of(users)})(?!\w)") if users else None

        def blinded(text):
            if self.passage:
                text = self.passage.sub("", text)
            text = HOME_PATH.sub(PATH, text)
            text = EMAIL.sub("[email]", text)
            if user:
                text = user.sub("[使用者]", text)
            for pattern, kind in RUNTIME_IDS:
                text = pattern.sub(renumber(kind), text)
            text = UUID.sub(renumber("識別碼"), text)
            text = STATION_ID.sub(new_id, text)
            text = NAMESPACE.sub(new_id, text)
            text = LISTING.sub(r"\1 [使用者] [大小]", text)
            text = LISTING_TOTAL.sub("total [大小]", text)
            text = MEMBER_EFFORT.sub(rf"\1{HIDDEN}", text)
            if self.commit:
                text = self.commit.sub(HIDDEN, text)
            if self.label:
                text = self.label.sub(HIDDEN, text)
            text = without_times(text, run)
            return outside_random_tokens(text, lambda part: self.model_name.sub(HIDDEN, part))

        return {name: blinded(text) for name, text in texts.items()}, new_ids

    def leftovers(self, text, runs):
        """What still gives something away, by rules that are looser than the ones that hid it."""
        days = {day for run in runs for day in days_of(run)}
        loose_dates = re.compile("|".join(
            rf"(?<!\d){day.year}\D{{0,3}}0?{day.month}\D{{0,3}}{day.day:02d}(?!\d)" for day in sorted(days)))
        checks = [
            ("product", self.product), ("model", self.family), ("date", loose_dates),
            ("home path", re.compile(r"/(?:Users|home)/\w")), ("email", EMAIL),
            *([("text version or run name", self.label)] if self.label else []),
            *([("commit", self.commit)] if self.commit else []),
            *([("hidden passage", self.passage_part)] if self.passage_part else []),
        ]
        for number, line in enumerate(text.splitlines(), 1):
            for kind, pattern in checks:
                for match in pattern.finditer(line):
                    if kind != "model" or not inside_random_token(line, match):
                        yield Leftover(number, kind, line[max(0, match.start() - 20):match.end() + 20])
            for match in FRACTION_OR_DIGITS.finditer(line):
                if match[1] and any(abs(int(match[1][:10]) - run.start) < VERY_NEAR for run in runs):
                    yield Leftover(number, "timestamp", line[max(0, match.start() - 20):match.end() + 20])


def inside_random_token(line, found):
    return any(token.start() <= found.start() < token.end() and is_random(token[0])
               for token in LONG_TOKEN.finditer(line))


def days_of(run):
    """The dates of the run, in this machine's zone and in UTC."""
    return {datetime.fromtimestamp(moment, zone).date() for moment in (run.start, run.end) for zone in (None, timezone.utc)}


def zoned_time(text):
    """Epoch seconds of an ISO time, or None without a zone. fromisoformat takes "Z" only from Python 3.11."""
    found = re.fullmatch(r"(\d{4}-\d\d-\d\d).(\d\d:\d\d)(:\d\d)?(?:[.,](\d+))? ?(Z|[+-]\d\d:?\d\d)", text)
    if not found:
        return None
    day, clock, seconds, fraction, zone = found.groups()
    zone = "+0000" if zone == "Z" else zone.replace(":", "")
    try:
        moment = datetime.strptime(f"{day}T{clock}{seconds or ':00'}{zone}", "%Y-%m-%dT%H:%M:%S%z")
    except ValueError:
        return None
    return moment.timestamp() + float(f"0.{fraction or 0}")


def without_times(text, run):
    """Times with a zone, and epoch numbers, become seconds since the run started. The others go."""
    def is_near(year, month, day):
        try:
            moment = datetime(int(year), int(month), int(day), tzinfo=timezone.utc).timestamp()
        except ValueError:
            return False
        return abs(moment - run.start) < NEAR

    def iso(match):
        if not is_near(*re.match(r"(\d+)-(\d+)-(\d+)", match[0]).groups()):
            return match[0]
        moment = zoned_time(match[0])
        return MOMENT if moment is None else f"{moment - run.start:+.1f}s"

    def number(match):
        moment = epoch_seconds(match[1], match[2])
        if moment is None:
            return match[0]
        glued = re.search(r"\w$", match.string[max(0, match.start() - 1):match.start()]) or re.match(
            r"\w", match.string[match.end():match.end() + 1])
        if abs(moment - run.start) >= (VERY_NEAR if glued else NEAR):
            return match[0]
        return f"{moment - run.start:.1f}"

    text = ISO_TIME.sub(iso, text)
    text = FILE_NAME_TIME.sub(MOMENT, text)
    text = re.sub(DATE, lambda m: DAY if is_near(m[1], m[3], m[4]) else m[0], text)
    text = COMPACT_TIME.sub(lambda m: MOMENT if is_near(m[1][:4], m[1][4:6], m[1][6:]) else m[0], text)
    text = NUMBER.sub(number, text)
    for pattern, new in WRITTEN_TIMES:
        text = pattern.sub(new, text)
    short_days = any_of({f"{day.month}/{day.day}" for day in days_of(run)})
    text = re.sub(rf"(?<![\d/])(?:{short_days})(?![\d/])", DAY, text)
    text = PROSE_CLOCK.sub(lambda m: m[0] if m[2] in run.planted_clocks else m[1] + MOMENT, text)
    during = clocks_during(run) - run.planted_clocks
    return BARE_CLOCK.sub(lambda m: MOMENT if m[0] in during else m[0], text)


def clocks_during(run):
    minutes = range(int(run.start), int(run.end) + 60, 60)
    return {datetime.fromtimestamp(moment, zone).strftime("%H:%M") for moment in minutes for zone in (None, timezone.utc)}
