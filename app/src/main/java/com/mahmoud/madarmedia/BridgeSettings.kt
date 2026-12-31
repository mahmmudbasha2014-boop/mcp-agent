package com.mahmoud.madarmedia

/** Connection settings for the MCP server the app talks to. */
data class BridgeSettings(
    val baseUrl: String = ParseKeys.DEFAULT_BASE_URL,
    val bearerToken: String = BuildConfig.BRIDGE_TOKEN_DEFAULT
)
