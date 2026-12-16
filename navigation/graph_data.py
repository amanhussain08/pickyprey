"""Built-in approximate road network for southern Karnataka.

This is a small, hand-built OFFLINE road graph used so the Mysuru -> Bengaluru congestion
re-routing demo works without internet and without a paid API key. Coordinates are real
town locations; road geometry between towns is APPROXIMATE (straight links with a gentle,
deterministic bend). When the internet is available and a trip falls outside this graph the
router uses the public OSRM service for real road geometry instead.
"""

# name: (lat, lon)
NODES = {
    "Mysuru": (12.2958, 76.6394),
    "Srirangapatna": (12.4214, 76.6947),
    "Mandya": (12.5218, 76.8951),
    "Maddur": (12.5846, 77.0449),
    "Channapatna": (12.6515, 77.2067),
    "Ramanagara": (12.7157, 77.2810),
    "Bidadi": (12.7983, 77.3896),
    "Kengeri": (12.9081, 77.4828),
    "Bengaluru": (12.9716, 77.5946),
    "Malavalli": (12.3847, 77.0638),
    "Kanakapura": (12.5460, 77.4189),
    "Harohalli": (12.6460, 77.4720),
    "Thalaghattapura": (12.8786, 77.5410),
    "Nagamangala": (12.8188, 76.7517),
    "Kunigal": (13.0230, 77.0250),
    "Nelamangala": (13.0987, 77.3940),
    "Tumakuru": (13.3379, 77.1010),
    "Hassan": (13.0072, 76.1003),
}

# Places users commonly type -> graph node (offline aliases).
ALIASES = {
    "mysore": "Mysuru", "mysuru": "Mysuru", "mysore palace": "Mysuru",
    "bangalore": "Bengaluru", "bengaluru": "Bengaluru", "bangaluru": "Bengaluru",
    "blr": "Bengaluru", "majestic": "Bengaluru",
    "srirangapatna": "Srirangapatna", "seringapatam": "Srirangapatna",
    "mandya": "Mandya", "maddur": "Maddur", "channapatna": "Channapatna",
    "ramanagara": "Ramanagara", "ramnagar": "Ramanagara", "bidadi": "Bidadi",
    "kengeri": "Kengeri", "malavalli": "Malavalli", "kanakapura": "Kanakapura",
    "harohalli": "Harohalli", "nagamangala": "Nagamangala", "kunigal": "Kunigal",
    "nelamangala": "Nelamangala", "tumakuru": "Tumakuru", "tumkur": "Tumakuru",
    "hassan": "Hassan", "thalaghattapura": "Thalaghattapura",
}

# (a, b, road name, free-flow km/h, road class)
# Distances are computed from the geometry; "bend" adds realism to the polylines.
EDGES = [
    ("Mysuru", "Srirangapatna", "NH275 (Bengaluru-Mysuru Expressway)", 80, "highway"),
    ("Srirangapatna", "Mandya", "NH275 (Bengaluru-Mysuru Expressway)", 90, "highway"),
    ("Mandya", "Maddur", "NH275 (Bengaluru-Mysuru Expressway)", 95, "highway"),
    ("Maddur", "Channapatna", "NH275 (Bengaluru-Mysuru Expressway)", 95, "highway"),
    ("Channapatna", "Ramanagara", "NH275 (Bengaluru-Mysuru Expressway)", 95, "highway"),
    ("Ramanagara", "Bidadi", "NH275 (Bengaluru-Mysuru Expressway)", 90, "highway"),
    ("Bidadi", "Kengeri", "NH275 (Mysuru Road)", 65, "arterial"),
    ("Kengeri", "Bengaluru", "Mysuru Road (city)", 35, "city"),
    # Southern alternative: Maddur - Malavalli - Kanakapura - Bengaluru (Kanakapura Road)
    ("Maddur", "Malavalli", "SH47 Maddur-Malavalli", 60, "state"),
    ("Malavalli", "Kanakapura", "SH Malavalli-Kanakapura", 55, "state"),
    ("Kanakapura", "Harohalli", "Kanakapura Road", 60, "state"),
    ("Harohalli", "Thalaghattapura", "Kanakapura Road", 65, "state"),
    ("Thalaghattapura", "Bengaluru", "Kanakapura Road (city)", 32, "city"),
    # Mid-route bypass links
    ("Channapatna", "Harohalli", "Channapatna-Harohalli Road", 65, "state"),
    ("Bidadi", "Harohalli", "Bidadi-Harohalli Road", 55, "state"),
    ("Kengeri", "Thalaghattapura", "Kengeri-Kanakapura link", 40, "arterial"),
    # Northern alternative: Mandya - Nagamangala - Kunigal - Nelamangala - Bengaluru
    ("Mandya", "Nagamangala", "SH Mandya-Nagamangala", 65, "state"),
    ("Nagamangala", "Kunigal", "SH Nagamangala-Kunigal", 65, "state"),
    ("Kunigal", "Nelamangala", "NH75 Kunigal-Nelamangala", 85, "highway"),
    ("Nelamangala", "Bengaluru", "NH48 (Tumakuru Road)", 55, "arterial"),
    ("Nelamangala", "Tumakuru", "NH48 (Tumakuru Road)", 90, "highway"),
    ("Kunigal", "Tumakuru", "NH75 Kunigal-Tumakuru", 75, "highway"),
    ("Nagamangala", "Hassan", "SH Nagamangala-Hassan", 60, "state"),
    ("Mysuru", "Hassan", "NH373 Mysuru-Hassan", 65, "state"),
    ("Srirangapatna", "Malavalli", "SH Srirangapatna-Malavalli", 55, "state"),
]

SUBDIVIDE_KM = 8.0  # edges are split into <= 8 km sub-edges so congestion can be localised
