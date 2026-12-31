package com.example.mcpagent

/** Connection settings for the MCP server the app talks to. */
data class BridgeSettings(
    val baseUrl: String = "",
    val bearerToken: String = ""
)
