"""Small flat-earth geometry for the simulator.

Over a lake (a few km at most) the earth is flat enough: lat / lon are turned into metres
east / north of a reference point. Points are (lat, lon) tuples in WGS84 decimal degrees.
"""

import math
from collections.abc import Sequence

EARTH_RADIUS = 6_371_000.0  # metres

Point = Sequence[float]  # (lat, lon)


def to_xy(point: Point, ref: Point) -> tuple[float, float]:
    """Metres (east, north) of `point` from `ref`."""
    x = math.radians(point[1] - ref[1]) * EARTH_RADIUS * math.cos(math.radians(ref[0]))
    y = math.radians(point[0] - ref[0]) * EARTH_RADIUS
    return x, y


def from_xy(x: float, y: float, ref: Point) -> tuple[float, float]:
    lat = ref[0] + math.degrees(y / EARTH_RADIUS)
    lon = ref[1] + math.degrees(x / (EARTH_RADIUS * math.cos(math.radians(ref[0]))))
    return lat, lon


def distance(a: Point, b: Point) -> float:
    x, y = to_xy(b, a)
    return math.hypot(x, y)


def bearing(a: Point, b: Point) -> float:
    """Direction from a to b in degrees, 0 = north, 90 = east."""
    x, y = to_xy(b, a)
    return math.degrees(math.atan2(x, y)) % 360


def move_towards(a: Point, b: Point, metres: float) -> tuple[tuple[float, float], bool]:
    """Go up to `metres` from a straight towards b. Returns (new point, arrived at b)."""
    d = distance(a, b)
    if d <= metres:
        return (b[0], b[1]), True
    x, y = to_xy(b, a)
    f = metres / d
    return from_xy(x * f, y * f, a), False


def inside(point: Point, polygon: Sequence[Point]) -> bool:
    """Is the point inside the polygon (ray casting; corners as (lat, lon))?"""
    lat, lon = point[0], point[1]
    result = False
    j = len(polygon) - 1
    for i in range(len(polygon)):
        lat_i, lon_i = polygon[i][0], polygon[i][1]
        lat_j, lon_j = polygon[j][0], polygon[j][1]
        if (lat_i > lat) != (lat_j > lat):
            lon_cross = lon_i + (lat - lat_i) * (lon_j - lon_i) / (lat_j - lat_i)
            if lon < lon_cross:
                result = not result
        j = i
    return result
