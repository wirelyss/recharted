import { NextRequest, NextResponse } from 'next/server'

// Generate token for the free react-tweet API
function getToken(id: string): string {
  return ((Number(id) / 1e15) * Math.PI)
    .toString(36)
    .replace(/(0+|\.)/g, '');
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const tweetId = searchParams.get('id')
  const tweetUrl = searchParams.get('url') // Add URL parameter for fallback
  
  if (!tweetId) {
    return NextResponse.json({ error: 'Tweet ID is required' }, { status: 400 })
  }

  try {
    const token = getToken(tweetId)
    const apiUrl = `https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&token=${token}`
    
    console.log(`Fetching tweet from: ${apiUrl}`)
    
    const response = await fetch(apiUrl)
    
    if (!response.ok) {
      throw new Error(`API request failed: ${response.status}`)
    }
    
    const data = await response.json()
    console.log('Tweet API response:', data)
    
    // Snowflake decode is the authoritative source of tweet creation time —
    // it embeds millisecond precision in the ID itself. The syndication API's
    // created_at is only second-precision, which is too coarse to pin a chart
    // anchor inside a 1-minute candle.
    let parsedTimestamp = new Date().toISOString()
    const TWITTER_EPOCH_MS = 1288834974657
    let snowflakeMs: number | null = null
    try {
      const tweetIdBigInt = BigInt(tweetId)
      const ms = Number(tweetIdBigInt >> BigInt(22)) + TWITTER_EPOCH_MS
      const snowflakeDate = new Date(ms)
      const year = snowflakeDate.getUTCFullYear()
      if (!isNaN(snowflakeDate.getTime()) && year >= 2010 && year <= new Date().getUTCFullYear() + 1) {
        snowflakeMs = ms
        parsedTimestamp = snowflakeDate.toISOString()
        console.log(`🎯 Snowflake-decoded tweet timestamp (ms precision): ${parsedTimestamp}`)
      }
    } catch (error) {
      console.error('Error decoding Snowflake timestamp from tweet ID:', error)
    }

    // Sanity check against created_at. If they disagree by more than a minute,
    // trust created_at (Snowflake decode could be wrong on a malformed ID).
    if (snowflakeMs !== null && data.created_at) {
      const apiDate = new Date(data.created_at)
      if (!isNaN(apiDate.getTime())) {
        const driftMs = Math.abs(apiDate.getTime() - snowflakeMs)
        if (driftMs > 60_000) {
          console.warn(`⚠️ Snowflake/API drift ${driftMs}ms exceeds 60s; falling back to created_at.`)
          parsedTimestamp = apiDate.toISOString()
        }
      }
    } else if (snowflakeMs === null && data.created_at) {
      const apiDate = new Date(data.created_at)
      if (!isNaN(apiDate.getTime())) {
        parsedTimestamp = apiDate.toISOString()
        console.log('Snowflake decode failed; using created_at:', parsedTimestamp)
      }
    }
    
    // Extract username from URL as fallback if API doesn't provide user data
    let fallbackUsername = "unknown"
    if (tweetUrl && (!data.user?.screen_name && !data.user?.name)) {
      const urlMatch = tweetUrl.match(/(?:twitter\.com|x\.com)\/([^\/]+)\/status\/(\d+)/)
      if (urlMatch) {
        fallbackUsername = urlMatch[1]
        console.log(`Using URL fallback username: ${fallbackUsername}`)
      }
    }
    
    const username = data.user?.screen_name || data.user?.name || fallbackUsername
    
    return NextResponse.json({
      username: username,
      handle: `@${data.user?.screen_name || fallbackUsername}`,
      text: data.text || "Tweet content unavailable",
      timestamp: parsedTimestamp,
      profileImage: data.user?.profile_image_url_https || data.user?.profile_image_url || null,
      // Remove engagement stats completely
    })
  } catch (error) {
    console.error('Error fetching tweet:', error)
    return NextResponse.json({ 
      error: 'Failed to fetch tweet data',
      details: error instanceof Error ? error.message : 'Unknown error'
    }, { status: 500 })
  }
} 
