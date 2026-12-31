"""The same tools exposed as a real MCP server over stdio.

Run it with:  python -m server.custom_tools
Install the extra dependency first:  pip install -r server/requirements-mcp.txt
"""

from mcp.server.fastmcp import FastMCP

from .tools import execute

mcp = FastMCP("CustomWorkspaceTools")


@mcp.tool()
def read_note(filename: str) -> str:
    """قراءة محتوى ملف ملاحظة من داخل مجلد workspace (قراءة فقط)."""
    return execute("read_note", {"filename": filename})


@mcp.tool()
def list_notes() -> str:
    """عرض قائمة الملفات داخل مجلد workspace (قراءة فقط)."""
    return execute("list_notes", {})


@mcp.tool()
def append_task(filename: str, task: str) -> str:
    """إضافة مهمة في نهاية ملف داخل workspace (تعديل — بيتطلب موافقة في الجسر)."""
    return execute("append_task", {"filename": filename, "task": task})


if __name__ == "__main__":
    mcp.run(transport="stdio")
