"""
Django ORM settings for VKU NetChat TCP Server (PostgreSQL).
"""

from pathlib import Path
import os
import socket

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = 'django-insecure-dp*fev3g84r$v22^l8iwi1jv=e115zz5%1lwia2btm(dufoi)f'
DEBUG = True
ALLOWED_HOSTS = ['*']

INSTALLED_APPS = [
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'chat.apps.ChatConfig',
]

# ==============================================================================
# DATABASE CONFIGURATION: PostgreSQL (chính) + SQLite fallback nếu chưa bật DB
# ==============================================================================
DB_NAME = os.environ.get('DB_NAME', 'zalo_chat')
DB_USER = os.environ.get('DB_USER', 'postgres')
DB_PASSWORD = os.environ.get('DB_PASSWORD', 'postgres')
DB_HOST = os.environ.get('DB_HOST', 'localhost')
DB_PORT = os.environ.get('DB_PORT', '5432')


def is_postgres_accessible(host, port):
    try:
        with socket.create_connection((host, int(port)), timeout=0.8):
            return True
    except Exception:
        return False


FORCE_POSTGRES = os.environ.get('FORCE_POSTGRES', '0') == '1'
POSTGRES_AVAILABLE = is_postgres_accessible(DB_HOST, DB_PORT)

if FORCE_POSTGRES or POSTGRES_AVAILABLE:
    print(f"[*] [DATABASE] Kết nối PostgreSQL: {DB_USER}@{DB_HOST}:{DB_PORT}/{DB_NAME}")
    DATABASES = {
        'default': {
            'ENGINE': 'django.db.backends.postgresql',
            'NAME': DB_NAME,
            'USER': DB_USER,
            'PASSWORD': DB_PASSWORD,
            'HOST': DB_HOST,
            'PORT': DB_PORT,
        }
    }
else:
    print(f"[*] [DATABASE] Cổng PostgreSQL ({DB_HOST}:{DB_PORT}) chưa phản hồi — dùng tạm SQLite.")
    DATABASES = {
        'default': {
            'ENGINE': 'django.db.backends.sqlite3',
            'NAME': BASE_DIR / 'db.sqlite3',
        }
    }

LANGUAGE_CODE = 'vi-vn'
TIME_ZONE = 'Asia/Ho_Chi_Minh'
USE_I18N = True
USE_TZ = True

MEDIA_URL = '/media/'
MEDIA_ROOT = BASE_DIR / 'media'

DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'
