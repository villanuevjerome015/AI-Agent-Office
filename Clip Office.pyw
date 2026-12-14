"""Double-click to open Clip Office. Starts the local server and opens the 3D office.
A small window stays open while it runs; close it to stop the agents."""
import json
import os
import subprocess
import sys
import threading
import tkinter as tk
import webbrowser
from pathlib import Path
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
os.chdir(HERE)
sys.path.insert(0, str(HERE))

URL = "http://127.0.0.1:8765/"


def open_office():
    import office_core
    exe = office_core.browser_executable()
    if exe:   # app-style window, no tabs or address bar
        subprocess.Popen([exe, f"--app={URL}", "--window-size=1500,920"])
    else:
        webbrowser.open(URL)


def ping() -> dict | None:
    try:
        with urlopen(URL + "api/ping", timeout=1.5) as r:
            j = json.loads(r.read())
            return j if j.get("app") == "clip-office" else None
    except Exception:
        return None


def stop_old() -> bool:
    """An older copy is still running after an update: ask it to save and exit."""
    import time
    from urllib.request import Request
    try:
        tok = (HERE / "data" / ".token").read_text("utf-8").strip()
        urlopen(Request(URL + "api/shutdown", data=b"{}", method="POST",
                        headers={"Content-Type": "application/json", "X-Office-Token": tok}), timeout=3)
    except Exception:
        return False
    for _ in range(30):
        if not ping():
            return True
        time.sleep(0.3)
    return False


running = ping()
if running and running.get("stale"):
    if not stop_old():
        root = tk.Tk()
        root.withdraw()
        from tkinter import messagebox
        messagebox.showinfo("Clip Office", "Clip Office was updated, but the old version is still running.\n\n"
                            "Click Stop on the small \"Clip Office is running\" window (it may be behind "
                            "other windows or minimized in the taskbar), then open Clip Office again.")
        sys.exit(0)
    running = None
if running:
    open_office()
    sys.exit(0)

try:
    import server
    server.start_backend()
    srv = server.make_server()
except Exception as err:   # show the reason instead of failing silently under pythonw
    root = tk.Tk()
    root.withdraw()
    from tkinter import messagebox
    messagebox.showerror("Clip Office", f"Clip Office could not start:\n\n{err}")
    sys.exit(1)

threading.Thread(target=srv.serve_forever, daemon=True).start()
open_office()

root = tk.Tk()
root.title("Clip Office")
root.geometry("330x130")
root.resizable(False, False)
ico = HERE / "clip_office.ico"
if ico.exists():
    root.iconbitmap(str(ico))
tk.Label(root, text="Clip Office is running", font=("Segoe UI", 12, "bold")).pack(pady=(14, 2))
tk.Label(root, text="Close this window to stop the agents.", font=("Segoe UI", 9), fg="#666").pack()
row = tk.Frame(root)
row.pack(pady=10)
tk.Button(row, text="Open office", width=14, command=open_office).pack(side="left", padx=4)
tk.Button(row, text="Stop", width=10, command=root.destroy).pack(side="left", padx=4)


def on_close():
    try:
        server.store.save_now()
    finally:
        root.destroy()


root.protocol("WM_DELETE_WINDOW", on_close)
root.mainloop()
try:
    server.store.save_now()
except Exception:
    pass
