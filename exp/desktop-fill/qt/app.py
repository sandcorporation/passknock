import json
import os
import sys

from PySide6 import __version__ as pyside_version
from PySide6.QtCore import QTimer, qVersion
from PySide6.QtWidgets import QApplication, QLineEdit, QPushButton, QVBoxLayout, QWidget


def report(message):
    with open(os.environ["FILL_LOG"], "a", encoding="utf-8") as log:
        log.write(json.dumps(message) + "\n")


app = QApplication(sys.argv)
window = QWidget()
window.setWindowTitle("Login")
window.setGeometry(28, 52, 460, 300)

user = QLineEdit()
user.setAccessibleName("User ID")
password = QLineEdit()
password.setAccessibleName("Password")
password.setEchoMode(QLineEdit.EchoMode.Password)
button = QPushButton("Sign in")

layout = QVBoxLayout(window)
for widget in (user, password, button):
    layout.addWidget(widget)


def live():
    report({"type": "live", "id": len(user.text()), "pw": len(password.text())})


def submit():
    values = {"id": user.text(), "pw": password.text()}
    report({"type": "submit", "state": values, "dom": values})


user.textChanged.connect(live)
password.textChanged.connect(live)
button.clicked.connect(submit)
user.returnPressed.connect(submit)
password.returnPressed.connect(submit)

window.show()
QTimer.singleShot(
    0,
    lambda: report(
        {
            "type": "ready",
            "hwnd": int(window.winId()),
            "pid": os.getpid(),
            "runtime": f"Qt {qVersion()}, PySide6 {pyside_version}",
        }
    ),
)
sys.exit(app.exec())
