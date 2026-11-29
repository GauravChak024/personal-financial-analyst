"""A stand-in for Node's MCP server, for tests: the same tools with fixed figures. It records each call's headers."""

from __future__ import annotations

import socket
import threading
import time

from mcp.server.fastmcp import Context, FastMCP
from mcp.server.transport_security import TransportSecuritySettings

FOOD_ROWS = [
    {"key": "Food delivery", "amount_paise": 1234500, "amount": "₹12,345.00", "count": 23},
    {"key": "Restaurants", "amount_paise": 845000, "amount": "₹8,450.00", "count": 6},
]


def build_app(calls: list[dict]):
    mcp = FastMCP("fake-pfa", stateless_http=True, json_response=True,
                  transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False))

    def record(ctx: Context, name: str, args: dict) -> str:
        headers = {}
        req = getattr(ctx.request_context, "request", None)
        if req is not None:
            headers = {k: v for k, v in req.headers.items() if k.startswith("x-pfa-")}
        calls.append({"tool": name, "args": args, "headers": headers})
        return f"e_{len(calls):04d}"

    @mcp.tool()
    def get_schema(ctx: Context) -> dict:
        """Views and their columns, categories, accounts, the data's date range and today's date."""
        return {"evidence_id": record(ctx, "get_schema", {}), "today": "2026-03-31",
                "date_range": {"from": "2025-04-01", "to": "2026-03-31"},
                "categories": ["Food delivery", "Restaurants", "Groceries", "Rent", "Fuel"],
                "views": {"v_transactions": ["id", "date", "account", "narration", "category", "amount_paise"]}}

    @mcp.tool()
    def spend_summary(ctx: Context, group_by: str, from_: str | None = None, to: str | None = None,
                      categories: list[str] | None = None) -> dict:
        """Spending totals grouped by category, group, merchant, month or account, between two dates."""
        ev = record(ctx, "spend_summary", {"group_by": group_by, "from": from_, "to": to, "categories": categories})
        rows = [r for r in FOOD_ROWS if not categories or r["key"] in categories]
        total = sum(r["amount_paise"] for r in rows)
        return {"evidence_id": ev, "rows": rows, "total_paise": total, "total": f"₹{total / 100:,.2f}",
                "count": sum(r["count"] for r in rows)}

    @mcp.tool()
    def search_transactions(ctx: Context, text: str | None = None, limit: int = 20) -> dict:
        """Find transactions by text, category, account, dates or amount."""
        ev = record(ctx, "search_transactions", {"text": text, "limit": limit})
        rows = [{"id": 1, "date": "2026-03-05", "narration": "UPI/SWIGGY", "amount_paise": -45000, "amount": "₹450.00"}]
        return {"evidence_id": ev, "rows": rows, "count": 1, "total_paise": -45000, "total": "₹450.00"}

    @mcp.tool()
    def run_sql(ctx: Context, sql: str) -> dict:
        """Run one read-only SELECT over the allowlisted views."""
        ev = record(ctx, "run_sql", {"sql": sql})
        if "drop" in sql.lower():
            return {"evidence_id": ev, "error": "only SELECT is allowed"}
        return {"evidence_id": ev, "columns": ["month", "out_paise"], "rows": [["2026-02", 1200000], ["2026-03", 1500000]],
                "row_count": 2, "truncated": False, "sql": sql}

    return mcp.streamable_http_app()


class FakeMCPServer:
    def __init__(self) -> None:
        self.calls: list[dict] = []
        self.port = _free_port()
        self.url = f"http://127.0.0.1:{self.port}/mcp"
        self._server = None
        self._thread: threading.Thread | None = None

    def start(self) -> "FakeMCPServer":
        import uvicorn

        config = uvicorn.Config(build_app(self.calls), host="127.0.0.1", port=self.port, log_level="warning",
                                lifespan="on")
        self._server = uvicorn.Server(config)
        self._thread = threading.Thread(target=self._server.run, daemon=True)
        self._thread.start()
        for _ in range(100):
            if self._server.started:
                return self
            time.sleep(0.05)
        raise RuntimeError("fake MCP server did not start")

    def stop(self) -> None:
        if self._server is not None:
            self._server.should_exit = True
        if self._thread is not None:
            self._thread.join(timeout=5)


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]
