#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

"""Best-effort Antigravity conversation title sync for /wt-task, /wt-campaign, and /wt-merge."""

from __future__ import annotations

import argparse
import http.client
import json
import math
import os
import re
import sys

sys.dont_write_bytecode = True

WT_PREFIX_RE = re.compile(
    r"^\s*(WTC?)\s*:\s*(?:(ALL)\s*:\s*(MERGING)\s*:\s*|(ANALYZE|DRAFT|BUILDING|REVIEW|MERGING)\s*:\s*)?"
)
LOOPBACK_HOST_PORT_RE = re.compile(r"^(127\.0\.0\.1|localhost):([1-9][0-9]{0,4})$")
LOOPBACK_IPV6_PORT_RE = re.compile(r"^\[(::1)\]:([1-9][0-9]{0,4})$")
TRUTHY_VALUES = {"1", "true", "yes", "on"}
VALID_PREFIXES = ("WT", "WTC")
DEFAULT_PREFIX = "WT"
MAX_RESPONSE_BYTES = 1_048_576
MAX_TIMEOUT_SECONDS = 60.0
ACTIVE_RUN_STATES = {"RUN_STATE_RUNNING", "RUN_STATE_CANCELLING"}
MODE_SUFFIXES = {
    "analyze": "ANALYZE: ",
    "draft": "DRAFT: ",
    "building": "BUILDING: ",
    "review": "REVIEW: ",
    "merging": "MERGING: ",
    "merging-all": "ALL: MERGING: ",
}
BLOCKED_TITLE_STATES = (
    ("building", "conversation_building"),
    ("analyze", "conversation_analyzing"),
    ("draft", "conversation_draft"),
)


class ConversationHttpError(Exception):
    """Represents a non-2xx HTTP response from the local ConversationService."""

    def __init__(self, status_code: int, reason: str = "") -> None:
        super().__init__(f"HTTP {status_code}: {reason}".strip())
        self.code = status_code


class ConversationRpcClient:
    """Persistent HTTP/1.1 keep-alive RPC client pinned to a validated loopback endpoint."""

    def __init__(
        self,
        host: str,
        port: int,
        csrf_token: str,
        timeout_seconds: float,
    ) -> None:
        self._host = host
        self._port = port
        self._csrf_token = csrf_token
        self._timeout = timeout_seconds
        self._conn: http.client.HTTPConnection | None = None

    def __enter__(self) -> ConversationRpcClient:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def close(self) -> None:
        if self._conn is not None:
            try:
                self._conn.close()
            except OSError:
                pass
            self._conn = None

    def _ensure_connection(self) -> http.client.HTTPConnection:
        if self._conn is None:
            self._conn = http.client.HTTPConnection(
                self._host,
                self._port,
                timeout=self._timeout,
            )
        return self._conn

    def post(self, method: str, payload: dict[str, object]) -> dict[str, object]:
        """Calls a Connect HTTP+JSON ConversationService method reusing the keep-alive socket."""
        request_path = f"/product.v1.ConversationService/{method}"
        encoded_body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "Connection": "keep-alive",
            "x-antigravity-csrf-token": self._csrf_token,
        }
        for attempt in range(2):
            reused = self._conn is not None
            conn = self._ensure_connection()
            try:
                conn.request("POST", request_path, body=encoded_body, headers=headers)
                response = conn.getresponse()
                status = response.status
                raw_bytes = response.read(MAX_RESPONSE_BYTES + 1)
                if len(raw_bytes) > MAX_RESPONSE_BYTES:
                    self.close()
                    raise ValueError(
                        f"ConversationService response exceeded {MAX_RESPONSE_BYTES} bytes"
                    )
                if response.will_close:
                    self.close()
                if status >= 400:
                    raise ConversationHttpError(status, response.reason)
                raw_response = raw_bytes.decode("utf-8", errors="replace")
                parsed = json.loads(raw_response)
                if not isinstance(parsed, dict):
                    raise ValueError(
                        f"Unexpected ConversationService response type: {type(parsed).__name__}"
                    )
                return parsed
            except (
                http.client.RemoteDisconnected,
                http.client.BadStatusLine,
                ConnectionResetError,
                BrokenPipeError,
                ConnectionAbortedError,
            ):
                self.close()
                if reused and attempt == 0:
                    continue
                raise
            except (http.client.HTTPException, OSError, TimeoutError):
                self.close()
                raise
        raise RuntimeError("Unreachable RPC retry state")


def parse_loopback_address(raw_address: str) -> tuple[str, int] | None:
    """Validates and parses a strict loopback address (`127.0.0.1:<p>`, `localhost:<p>`, `[::1]:<p>`)."""
    cleaned = raw_address.strip()
    if not cleaned:
        return None
    match = LOOPBACK_HOST_PORT_RE.match(cleaned) or LOOPBACK_IPV6_PORT_RE.match(cleaned)
    if match is None:
        return None
    host = match.group(1)
    port = int(match.group(2))
    if not (1 <= port <= 65535):
        return None
    return host, port


def validate_timeout_arg(raw_value: str) -> float:
    """Validates `--timeout` as a finite float strictly in `(0, 60]`."""
    try:
        value = float(raw_value)
    except ValueError as error:
        raise argparse.ArgumentTypeError(f"Invalid --timeout value: {raw_value!r}") from error
    if not math.isfinite(value) or value <= 0.0 or value > MAX_TIMEOUT_SECONDS:
        raise argparse.ArgumentTypeError(
            f"--timeout must be a finite number in (0, {int(MAX_TIMEOUT_SECONDS)}], got: {raw_value!r}"
        )
    return value


def normalize_whitespace(raw_text: str) -> str:
    """Collapses repeated whitespace into single spaces."""
    return " ".join(raw_text.split())


def parse_wt_title_state(title: str) -> tuple[str | None, str, str]:
    """Parses leading WT(C) lifecycle prefix, state (analyze|draft|building|review|merging|bare|none), and base title."""
    current = title
    detected_prefix: str | None = None
    detected_state = "none"
    while True:
        match = WT_PREFIX_RE.match(current)
        if not match:
            break
        if detected_prefix is None:
            detected_prefix = match.group(1)
            raw_stage = match.group(3) or match.group(4)
            detected_state = raw_stage.lower() if raw_stage else "bare"
        current = current[match.end() :]
    return detected_prefix, detected_state, normalize_whitespace(current)


def strip_wt_prefixes(title: str) -> tuple[str, str | None]:
    """Strips repeated leading WT(C): lifecycle prefixes down to the base title."""
    detected_prefix, _state, base_title = parse_wt_title_state(title)
    return base_title, detected_prefix


def resolve_root_prefix(
    explicit_prefix: str | None,
    detected_prefix: str | None,
    require_existing_prefix: bool,
) -> str:
    """Resolves the root prefix (WT or WTC) while preserving cross-conversation isolation."""
    if require_existing_prefix:
        return detected_prefix or DEFAULT_PREFIX
    if explicit_prefix is not None:
        return explicit_prefix
    return detected_prefix or DEFAULT_PREFIX


def compute_target_title(
    mode: str,
    current_title: str,
    fallback: str,
    require_existing_prefix: bool = False,
    prefix: str | None = None,
    title_override: str = "",
) -> str | None:
    """Computes the desired title for mode, or None when no update is needed."""
    if prefix is not None and prefix not in VALID_PREFIXES:
        raise ValueError(f"Unsupported title prefix: {prefix}")
    if mode == "merging-all" and prefix == "WTC":
        raise ValueError("Mode 'merging-all' does not support prefix WTC")

    normalized_current = normalize_whitespace(current_title)
    base_title, detected_prefix = strip_wt_prefixes(normalized_current)
    fallback_base, _ = strip_wt_prefixes(fallback)
    override_base, _ = strip_wt_prefixes(title_override)

    if mode == "clear":
        if detected_prefix is None or not base_title:
            return None
        return base_title if base_title != normalized_current else None

    if require_existing_prefix and detected_prefix is None:
        return None

    effective_base = (override_base if not require_existing_prefix else "") or base_title or fallback_base
    if not effective_base:
        return None

    if mode == "merging-all":
        root_prefix = DEFAULT_PREFIX
    else:
        root_prefix = resolve_root_prefix(prefix, detected_prefix, require_existing_prefix)
    suffix = MODE_SUFFIXES[mode]
    desired = f"{root_prefix}: {suffix}{effective_base}"
    return desired if desired != normalized_current else None


def extract_current_title(conversation: dict[str, object]) -> str:
    """Extracts annotations.title from a Conversation payload."""
    annotations = conversation.get("annotations")
    if not isinstance(annotations, dict):
        return ""
    raw_title = annotations.get("title")
    return raw_title if isinstance(raw_title, str) else ""


def extract_run_state(conversation: dict[str, object]) -> str:
    """Extracts state.runState from a Conversation payload."""
    state = conversation.get("state")
    if not isinstance(state, dict):
        return ""
    raw_run_state = state.get("runState")
    return raw_run_state if isinstance(raw_run_state, str) else ""


def inspect_conversations(
    client: ConversationRpcClient,
    conversation_ids: list[str],
) -> dict[str, dict[str, object]]:
    """Fetches title, lifecycle state, and runState for each unique conversation ID."""
    inspected: dict[str, dict[str, object]] = {}
    transport_failed = False
    for raw_id in conversation_ids:
        conversation_id = raw_id.strip()
        if not conversation_id or conversation_id in inspected:
            continue
        if transport_failed:
            inspected[conversation_id] = {"found": False, "error": "request_failed"}
            continue
        try:
            conversation = client.post("GetConversation", {"conversationId": conversation_id})
            title = extract_current_title(conversation)
            prefix, title_state, base_title = parse_wt_title_state(title)
            inspected[conversation_id] = {
                "found": True,
                "title": title,
                "base_title": base_title,
                "prefix": prefix,
                "state": title_state,
                "run_state": extract_run_state(conversation),
            }
        except ConversationHttpError as error:
            error_kind = "not_found" if error.code == 404 else "request_failed"
            inspected[conversation_id] = {"found": False, "error": error_kind}
        except (http.client.HTTPException, TimeoutError, OSError):
            inspected[conversation_id] = {"found": False, "error": "request_failed"}
            transport_failed = True
        except (ValueError, json.JSONDecodeError):
            inspected[conversation_id] = {"found": False, "error": "request_failed"}
    return inspected


def select_representative_conversation(
    found_entries: list[tuple[str, dict[str, object]]],
    preferred_state: str | None = None,
    prefer_running: bool = False,
    current_conversation_id: str = "",
) -> tuple[str, str]:
    """Selects a human-readable (conv_state, conv_title) summary from inspected entries."""
    if not found_entries:
        return "unavailable", ""
    if prefer_running:
        for conversation_id, info in found_entries:
            if conversation_id != current_conversation_id and info.get("run_state") in ACTIVE_RUN_STATES:
                return str(info.get("state", "none")), normalize_whitespace(str(info.get("title", "")))
    if preferred_state is not None:
        for _conversation_id, info in found_entries:
            if info.get("state") == preferred_state:
                return str(info.get("state", "none")), normalize_whitespace(str(info.get("title", "")))
    first_info = found_entries[0][1]
    return str(first_info.get("state", "none")), normalize_whitespace(str(first_info.get("title", "")))


def classify_queue_entry(
    wt_state: str,
    has_upstream: str,
    ahead: int,
    conversation_ids: list[str],
    api_available: bool,
    inspected_by_id: dict[str, dict[str, object]],
    current_conversation_id: str,
    allow_current_merging: bool,
    allow_campaign: bool = False,
) -> tuple[str, str, str, str]:
    """Classifies one worktree row fail-closed into (status, reason, conv_state, conv_title)."""
    found_entries = [
        (conversation_id, inspected_by_id[conversation_id])
        for conversation_id in conversation_ids
        if inspected_by_id.get(conversation_id, {}).get("found")
    ]
    default_conv_state, default_conv_title = select_representative_conversation(found_entries)
    if not conversation_ids:
        default_conv_state = "unbound"
    elif not api_available:
        default_conv_state = "unavailable"

    if wt_state in ("rebasing", "dirty", "missing", "primary_root", "detached"):
        return "skip", wt_state, default_conv_state, default_conv_title
    if has_upstream == "yes":
        return "skip", "has_upstream", default_conv_state, default_conv_title
    if ahead <= 0:
        return "skip", "zero_commits", default_conv_state, default_conv_title
    if not api_available:
        return "skip", "title_api_unavailable", default_conv_state, default_conv_title
    if not conversation_ids:
        return "skip", "no_conversation_binding", default_conv_state, default_conv_title
    has_request_failure = any(
        inspected_by_id.get(conversation_id, {}).get("error") == "request_failed"
        for conversation_id in conversation_ids
    )
    if has_request_failure or not found_entries:
        return "skip", "conversation_unavailable", default_conv_state, default_conv_title

    for conversation_id, info in found_entries:
        if conversation_id != current_conversation_id and info.get("run_state") in ACTIVE_RUN_STATES:
            conv_state, conv_title = select_representative_conversation(
                found_entries,
                prefer_running=True,
                current_conversation_id=current_conversation_id,
            )
            return "skip", "conversation_running", conv_state, conv_title

    for conversation_id, info in found_entries:
        is_allowed_self_merging = allow_current_merging and conversation_id == current_conversation_id
        if info.get("state") == "merging" and not is_allowed_self_merging:
            conv_state, conv_title = select_representative_conversation(found_entries, preferred_state="merging")
            return "skip", "conversation_merging", conv_state, conv_title

    for blocked_state, skip_reason in BLOCKED_TITLE_STATES:
        if any(info.get("state") == blocked_state for _conversation_id, info in found_entries):
            conv_state, conv_title = select_representative_conversation(
                found_entries, preferred_state=blocked_state
            )
            return "skip", skip_reason, conv_state, conv_title

    if not allow_campaign:
        for _conversation_id, info in found_entries:
            if info.get("prefix") == "WTC":
                return (
                    "skip",
                    "conversation_campaign",
                    str(info.get("state", "none")),
                    normalize_whitespace(str(info.get("title", ""))),
                )

    allowed_prefixes = VALID_PREFIXES if allow_campaign else (DEFAULT_PREFIX,)
    for conversation_id, info in found_entries:
        if info.get("prefix") not in allowed_prefixes or not info.get("base_title"):
            continue
        is_review_state = info.get("state") == "review"
        is_allowed_self_merging = (
            allow_current_merging
            and conversation_id == current_conversation_id
            and info.get("state") == "merging"
        )
        if is_review_state or is_allowed_self_merging:
            return (
                "ready",
                "ready",
                str(info.get("state", "none")),
                normalize_whitespace(str(info.get("title", ""))),
            )

    return "skip", "conversation_unmarked", default_conv_state, default_conv_title


def run_inspect_mode(
    args: argparse.Namespace,
    api_available: bool,
    unavailable_reason: str,
    endpoint: tuple[str, int] | None,
    csrf_token: str,
) -> int:
    """Handles `wt-title.py inspect` returning structured JSON for requested conversation IDs."""
    if not api_available or endpoint is None:
        payload = {
            "available": False,
            "reason": unavailable_reason,
            "conversations": {},
        }
        print(json.dumps(payload, ensure_ascii=False))
        return 0

    host, port = endpoint
    with ConversationRpcClient(host, port, csrf_token, args.timeout) as client:
        inspected = inspect_conversations(client=client, conversation_ids=args.conversation_id)
    payload = {
        "available": True,
        "reason": "ok",
        "conversations": inspected,
    }
    print(json.dumps(payload, ensure_ascii=False))
    return 0


def run_ready_queue_mode(
    args: argparse.Namespace,
    api_available: bool,
    endpoint: tuple[str, int] | None,
    csrf_token: str,
    current_conversation_id: str,
) -> int:
    """Classifies TSV worktree rows from stdin into deterministic ready/skip merge queue output."""
    raw_rows: list[tuple[str, str, str, int, int, str, str, int, list[str], bool]] = []
    all_conversation_ids: list[str] = []

    for raw_line in sys.stdin:
        stripped_line = raw_line.rstrip("\r\n")
        if not stripped_line:
            continue
        parts = stripped_line.split("\t")
        if len(parts) < 9:
            slug = parts[0] if len(parts) > 0 else ""
            branch = parts[1] if len(parts) > 1 else ""
            wt_path = parts[2] if len(parts) > 2 else ""
            wt_state = parts[5] if len(parts) > 5 else "invalid"
            raw_rows.append((slug, branch, wt_path, 0, 0, wt_state, "no", 0, [], True))
            continue
        slug = parts[0]
        branch = parts[1]
        wt_path = parts[2]
        wt_state = parts[5]
        has_upstream = parts[6]
        conv_ids = [item.strip() for item in parts[8].split(",") if item.strip()]
        try:
            ahead = int(parts[3])
            behind = int(parts[4])
            tip_epoch = int(parts[7])
        except ValueError:
            raw_rows.append((slug, branch, wt_path, 0, 0, wt_state, has_upstream, 0, [], True))
            continue
        raw_rows.append((slug, branch, wt_path, ahead, behind, wt_state, has_upstream, tip_epoch, conv_ids, False))
        all_conversation_ids.extend(conv_ids)

    if not raw_rows:
        if args.json_output:
            print("[]")
        elif not args.porcelain:
            print("No active wt/* worktrees.")
        return 0

    inspected_by_id: dict[str, dict[str, object]] = {}
    if api_available and endpoint is not None and all_conversation_ids:
        host, port = endpoint
        with ConversationRpcClient(host, port, csrf_token, args.timeout) as client:
            inspected_by_id = inspect_conversations(
                client=client,
                conversation_ids=all_conversation_ids,
            )

    classified: list[tuple[str, str, str, str, str, int, int, str, int, str, str]] = []
    for slug, branch, wt_path, ahead, behind, wt_state, has_upstream, tip_epoch, conv_ids, malformed in raw_rows:
        if malformed:
            classified.append(
                ("skip", "invalid_row", slug, branch, wt_path, 0, 0, wt_state, 0, "unavailable", "")
            )
            continue
        status, reason, conv_state, conv_title = classify_queue_entry(
            wt_state=wt_state,
            has_upstream=has_upstream,
            ahead=ahead,
            conversation_ids=conv_ids,
            api_available=api_available,
            inspected_by_id=inspected_by_id,
            current_conversation_id=current_conversation_id,
            allow_current_merging=args.allow_current_merging,
            allow_campaign=args.allow_campaign,
        )
        classified.append(
            (status, reason, slug, branch, wt_path, ahead, behind, wt_state, tip_epoch, conv_state, conv_title)
        )

    ready_rows = sorted((row for row in classified if row[0] == "ready"), key=lambda row: (row[8], row[2]))
    skip_rows = sorted((row for row in classified if row[0] != "ready"), key=lambda row: row[2])
    ordered_rows = ready_rows + skip_rows

    if args.json_output:
        json_rows = [
            {
                "ahead": ahead,
                "behind": behind,
                "branch": branch,
                "conversation_state": conv_state,
                "conversation_title": conv_title,
                "reason": reason,
                "slug": slug,
                "state": wt_state,
                "status": status,
                "tip_epoch": tip_epoch,
                "worktree": wt_path,
            }
            for status, reason, slug, branch, wt_path, ahead, behind, wt_state, tip_epoch, conv_state, conv_title in ordered_rows
        ]
        print(json.dumps(json_rows, indent=2, ensure_ascii=False))
        return 0

    if args.porcelain:
        for row in ordered_rows:
            print("\t".join(str(field) for field in row))
        return 0

    print(f"{'STATUS':<7} {'SLUG':<26} {'AHEAD':<6} {'BEHIND':<7} {'STATE':<9} {'REASON':<24} {'CONVERSATION'}")
    for status, reason, slug, _branch, _path, ahead, behind, wt_state, _epoch, _conv_state, conv_title in ordered_rows:
        display_title = conv_title or "-"
        print(f"{status:<7} {slug:<26} {ahead:<6} {behind:<7} {wt_state:<9} {reason:<24} {display_title}")
    return 0


def sync_single_conversation(
    client: ConversationRpcClient,
    conversation_id: str,
    mode: str,
    fallback: str,
    require_existing_prefix: bool,
    prefix: str | None = None,
    title_override: str = "",
) -> tuple[str, str]:
    """Reads and updates one conversation title if a state transition is needed."""
    conversation = client.post("GetConversation", {"conversationId": conversation_id})
    current_title = extract_current_title(conversation)
    desired_title = compute_target_title(
        mode=mode,
        current_title=current_title,
        fallback=fallback,
        require_existing_prefix=require_existing_prefix,
        prefix=prefix,
        title_override=title_override,
    )
    if desired_title is None:
        return "unchanged", current_title

    client.post(
        "UpdateConversation",
        {
            "conversationId": conversation_id,
            "annotations": {"title": desired_title},
        },
    )
    return "updated", desired_title


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Sync Antigravity conversation title for /wt-task, /wt-campaign, and /wt-merge."
    )
    parser.add_argument(
        "mode",
        choices=("analyze", "draft", "building", "review", "merging", "merging-all", "clear", "inspect", "ready-queue"),
    )
    parser.add_argument("--prefix", choices=VALID_PREFIXES, default=None)
    parser.add_argument("--title", default="")
    parser.add_argument("--fallback", default="")
    parser.add_argument("--extra-conversation-id", action="append", default=[])
    parser.add_argument("--conversation-id", action="append", default=[])
    parser.add_argument("--skip-current", action="store_true")
    parser.add_argument("--porcelain", action="store_true")
    parser.add_argument("--json", action="store_true", dest="json_output")
    parser.add_argument("--allow-current-merging", action="store_true")
    parser.add_argument("--allow-campaign", action="store_true")
    parser.add_argument("--timeout", type=validate_timeout_arg, default=3.0)
    parser.add_argument("--quiet", action="store_true")
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    args = parse_args(argv)

    disabled = os.environ.get("STRATOMICON_WT_DISABLE_TITLE", "").strip().lower()
    address = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "").strip()
    csrf_token = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "")
    current_conversation_id = os.environ.get("ANTIGRAVITY_CONVERSATION_ID", "").strip()

    endpoint = parse_loopback_address(address) if address else None
    if disabled in TRUTHY_VALUES:
        api_available = False
        unavailable_reason = "disabled"
    elif endpoint is None:
        api_available = False
        unavailable_reason = "unavailable"
    else:
        api_available = True
        unavailable_reason = "ok"

    if args.mode == "inspect":
        return run_inspect_mode(args, api_available, unavailable_reason, endpoint, csrf_token)
    if args.mode == "ready-queue":
        return run_ready_queue_mode(args, api_available, endpoint, csrf_token, current_conversation_id)

    if not api_available or endpoint is None:
        return 0

    targets: list[tuple[str, bool]] = []
    seen: set[str] = set()
    if current_conversation_id and not args.skip_current:
        targets.append((current_conversation_id, False))
        seen.add(current_conversation_id)

    if args.mode != "merging-all":
        for raw_id in args.extra_conversation_id:
            cleaned_id = raw_id.strip()
            if args.skip_current and cleaned_id == current_conversation_id:
                continue
            if cleaned_id and cleaned_id not in seen:
                targets.append((cleaned_id, True))
                seen.add(cleaned_id)

    if not targets:
        return 0

    host, port = endpoint
    with ConversationRpcClient(host, port, csrf_token, args.timeout) as client:
        for conversation_id, require_prefix in targets:
            try:
                status, title = sync_single_conversation(
                    client=client,
                    conversation_id=conversation_id,
                    mode=args.mode,
                    fallback=args.fallback if not require_prefix else "",
                    require_existing_prefix=require_prefix,
                    prefix=args.prefix,
                    title_override=args.title if not require_prefix else "",
                )
                if not args.quiet:
                    print(f"conversation_id={conversation_id}")
                    print(f"status={status}")
                    print(f"title={title}")
            except (
                ConversationHttpError,
                http.client.HTTPException,
                TimeoutError,
                OSError,
                ValueError,
                json.JSONDecodeError,
            ) as error:
                if not args.quiet:
                    print(
                        f"Warning: failed to sync conversation title for {conversation_id}: {error}",
                        file=sys.stderr,
                    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
