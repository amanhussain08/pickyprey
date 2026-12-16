import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)
os.environ.setdefault("SMARTDRIVE_ONLINE", "0")   # tests must not depend on the internet
os.environ.setdefault("SMARTDRIVE_YOLO", "0")
