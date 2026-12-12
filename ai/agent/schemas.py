"""The /chat request, and the agent's error."""

from __future__ import annotations

from pydantic import BaseModel, Field

from ai.llm import LLMConfig
from ai.memory.schemas import MemoryFact


class ChatLLMConfig(LLMConfig):
    context_length: int | None = None


class MCPConfig(BaseModel):
    url: str
    headers: dict[str, str] = Field(default_factory=dict)


class Budget(BaseModel):
    tool_calls: int = Field(default=6, ge=0, le=20)
    seconds: float = Field(default=60, gt=0, le=600)


class UnseenTurn(BaseModel):
    """A question Node answered from its cache: taken into the history when the conversation has none."""

    question: str
    answer: str
    tools: list[dict] = Field(default_factory=list, max_length=20)  # {name, args, summary, evidence_id}


class ChatRequest(BaseModel):
    conversation_id: str = Field(min_length=1, max_length=200)
    message_id: str | None = None
    message: str = Field(min_length=1, max_length=4000)
    llm: ChatLLMConfig
    mcp: MCPConfig
    budget: Budget = Field(default_factory=Budget)
    today: str | None = None  # YYYY-MM-DD; the user's date (Node's clock, IST)
    thinking: bool | None = None  # None: the router decides; true/false: "ask again with thinking" and friends
    memory: list[MemoryFact] = Field(default_factory=list, max_length=50)  # confirmed facts, newest first
    unseen: list[UnseenTurn] = Field(default_factory=list, max_length=50)


class AgentError(Exception):
    """A failure that ends the stream with {"type": "error", "code": ..., "message": ...}."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message
