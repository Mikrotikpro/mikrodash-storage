# میکرودش استوریج

فضای ابری شخصی روی روتر میکروتیک (copyparty + Caddy در یک کانتینر).

## پیش‌نیازها
- RouterOS 7.23 یا بالاتر، پکیج container و `device-mode container=yes`
- فلش یا دیسک با فرمت ext4
- IP عمومی و دامنه‌ای که به آن اشاره کند
- پورت‌های ۸۰ و ۴۴۳ آزاد

## نصب
فایل `router/install.rsc` را روی روتر کپی کنید و در ترمینال:

    :global mdsDomain "cloud.example.com"
    /import file-name=install.rsc

رمزهای اولین اجرا در `<disk>/mdstorage/cfg/first-passwords.txt` است؛ بردارید و فایل را پاک کنید.

- `admin`: دسترسی کامل
- `bak`: فقط ارسال به `/backup/`

## حذف
    /import file-name=uninstall.rsc

فایل‌ها روی دیسک می‌مانند.
