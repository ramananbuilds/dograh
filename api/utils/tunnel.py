"""Utility for getting the cloudflared tunnel URL at runtime."""

import asyncio
import re
import time
from typing import Optional

import aiohttp
from loguru import logger

_PROBE_TIMEOUT_SECONDS = 1.5
_NEGATIVE_CACHE_TTL_SECONDS = 60.0


class TunnelURLProvider:
    """Provider for getting tunnel URLs from cloudflared service."""

    _negative_cache_until: float = 0.0

    @classmethod
    def reset_cache(cls) -> None:
        """Clear negative probe cache (used in tests)."""
        cls._negative_cache_until = 0.0

    @classmethod
    async def get_tunnel_urls(cls) -> tuple[str, str]:
        """
        Get the tunnel URLs for external access.

        Returns:
            tuple[str, str]: (https_url, wss_url) - Both URLs include full protocol

        Raises:
            ValueError: If no tunnel URL can be determined
        """

        try:
            # Try to get URL from cloudflared metrics
            urls = await cls._get_cloudflared_urls()
            if urls:
                return urls
        except Exception as e:
            logger.warning(f"Failed to get tunnel URL from cloudflared: {e}")

        raise ValueError(
            "No tunnel URL available. Please set BACKEND_API_ENDPOINT environment "
            "variable or ensure cloudflared service is running."
        )

    @classmethod
    async def _get_cloudflared_urls(cls) -> Optional[tuple[str, str]]:
        """
        Query cloudflared metrics endpoint to get the tunnel URLs.

        Returns:
            Optional[tuple[str, str]]: (https_url, wss_url) with full protocols, or None if not found
        """
        now = time.monotonic()
        if now < cls._negative_cache_until:
            return None

        try:
            # Try to connect to cloudflared metrics endpoint
            # The service name in docker-compose is 'cloudflared'
            metrics_url = "http://cloudflared:2000/metrics"

            async def _fetch() -> Optional[tuple[str, str]]:
                async with aiohttp.ClientSession() as session:
                    async with session.get(
                        metrics_url,
                        timeout=aiohttp.ClientTimeout(total=_PROBE_TIMEOUT_SECONDS),
                    ) as response:
                        if response.status != 200:
                            logger.warning(
                                f"Cloudflared metrics returned status {response.status}"
                            )
                            return None

                        text = await response.text()

                        # Look for the tunnel URL in metrics
                        # Cloudflared exposes this in the userHostname metric
                        match = re.search(r'userHostname="([^"]+)"', text)
                        if match:
                            hostname = match.group(1)
                            hostname = hostname.replace("https://", "").replace(
                                "wss://", ""
                            )
                            return "https://" + hostname, "wss://" + hostname

                        # Alternative: Look for trycloudflare.com domain
                        match = re.search(r"([a-z0-9-]+\.trycloudflare\.com)", text)
                        if match:
                            hostname = match.group(1)
                            hostname = hostname.replace("https://", "").replace(
                                "wss://", ""
                            )
                            return f"https://{hostname}", f"wss://{hostname}"

                        logger.warning(
                            "Could not find tunnel URL in cloudflared metrics"
                        )
                        return None

            result = await asyncio.wait_for(_fetch(), timeout=_PROBE_TIMEOUT_SECONDS)
            if result is None:
                cls._negative_cache_until = (
                    time.monotonic() + _NEGATIVE_CACHE_TTL_SECONDS
                )
            else:
                cls._negative_cache_until = 0.0
            return result

        except (asyncio.TimeoutError, TimeoutError):
            cls._negative_cache_until = time.monotonic() + _NEGATIVE_CACHE_TTL_SECONDS
            logger.warning("Timeout connecting to cloudflared metrics endpoint")
            return None
        except aiohttp.ClientError as e:
            cls._negative_cache_until = time.monotonic() + _NEGATIVE_CACHE_TTL_SECONDS
            logger.warning(f"Error connecting to cloudflared: {e}")
            return None
        except Exception as e:
            cls._negative_cache_until = time.monotonic() + _NEGATIVE_CACHE_TTL_SECONDS
            logger.error(f"Unexpected error getting cloudflared URL: {e}")
            return None
