from hashlib import sha256
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET
import sys

from msoffcrypto import OfficeFile
from msoffcrypto.exceptions import DecryptionError, EncryptionError, InvalidKeyError
from olefile import OleFileIO

password, expected_hash = sys.argv[1:]
encrypted = Path('/source.xlsx').read_bytes()
office = OfficeFile(BytesIO(encrypted))
assert office.type == 'agile'
assert office.info['passwordKeyBits'] == 256
assert office.info['passwordHashAlgorithm'] == 'SHA512'
assert office.info['spinValue'] == 100000
office.load_key(password=password, verify_password=True)
plain = BytesIO()
office.decrypt(plain, verify_integrity=True)
assert sha256(plain.getvalue()).hexdigest() == expected_hash

ns = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
with ZipFile(plain) as original:
    sheet = original.read('xl/worksheets/sheet1.xml')
    root = ET.fromstring(sheet)
    assert root.find('.//s:c[@r="B2"]/s:v', ns).text == '7'
    assert root.find('.//s:c[@r="D2"]/s:f', ns).text == 'B2*2'
    assert root.find('.//s:pane', ns).get('topLeftCell') == 'C2'
    workbook = ET.fromstring(original.read('xl/workbook.xml'))
    sheets = workbook.find('s:sheets', ns)
    assert [s.get('name') for s in sheets] == ['Data', 'Audit']
    assert sheets[1].get('state') == 'veryHidden'

    # Change only the two fixture values, preserving all other XML bytes.
    assert sheet.count(b'<v>7</v>') == sheet.count(b'<v>14</v>') == 1
    changed = sheet.replace(b'<v>7</v>', b'<v>9</v>').replace(b'<v>14</v>', b'<v>18</v>')
    root = ET.fromstring(changed)
    assert root.find('.//s:c[@r="B2"]/s:v', ns).text == '9'
    assert root.find('.//s:c[@r="D2"]/s:v', ns).text == '18'
    assert root.find('.//s:c[@r="D2"]/s:f', ns).text == 'B2*2'
    edited = BytesIO()
    with ZipFile(edited, 'w') as output:
        output.comment = original.comment
        for info in original.infolist():
            output.writestr(info, changed if info.filename == 'xl/worksheets/sheet1.xml' else original.read(info))
    with ZipFile(edited) as check:
        assert check.namelist() == original.namelist()
        for name in original.namelist():
            assert check.read(name) == (changed if name == 'xl/worksheets/sheet1.xml' else original.read(name))

result = BytesIO()
OfficeFile(BytesIO(edited.getvalue())).encrypt(password, result)
assert result.getvalue()[:8] == bytes.fromhex('d0cf11e0a1b11ae1')
check = OfficeFile(BytesIO(result.getvalue()))
assert check.is_encrypted() and check.type == 'agile'
check.load_key(password=password, verify_password=True)
roundtrip = BytesIO()
check.decrypt(roundtrip, verify_integrity=True)
assert roundtrip.getvalue() == edited.getvalue()
Path('/edited.xlsx').write_bytes(edited.getvalue())
Path('/encrypted.xlsx').write_bytes(result.getvalue())

def corrupt_stream(data, name, offset):
    stream = BytesIO(data)
    with OleFileIO(stream, write_mode=True) as container:
        content = bytearray(container.openstream(name).read())
        if offset is None:
            offset = content.index(b'encryptedHmacValue="') + len(b'encryptedHmacValue="')
            content[offset] = ord('A') if content[offset] != ord('A') else ord('B')
        else:
            content[offset] ^= 1
        container.write_stream(name, bytes(content))
    return stream.getvalue()

payload_tamper = corrupt_stream(encrypted, 'EncryptedPackage', 20)
integrity_tamper = corrupt_stream(encrypted, 'EncryptionInfo', None)
# Version 4:5 is not a supported encryption format.
unsupported = corrupt_stream(encrypted, 'EncryptionInfo', 2)
for data, key, error, message in [
    (encrypted, 'wrong', InvalidKeyError, 'Key verification failed'),
    (result.getvalue(), 'wrong', InvalidKeyError, 'Key verification failed'),
    (payload_tamper, password, InvalidKeyError, 'Payload integrity verification failed'),
    (integrity_tamper, password, InvalidKeyError, 'Payload integrity verification failed'),
    (unsupported, password, DecryptionError, 'Unsupported EncryptionInfo version'),
]:
    output = BytesIO()
    try:
        invalid = OfficeFile(BytesIO(data))
        invalid.load_key(password=key, verify_password=True)
        invalid.decrypt(output, verify_integrity=True)
        raise AssertionError('Invalid input accepted')
    except error as failure:
        assert message in str(failure)
    assert output.getvalue() == b''

output = BytesIO()
try:
    OfficeFile(BytesIO(encrypted)).encrypt(password, output)
    raise AssertionError('Already encrypted input accepted')
except EncryptionError:
    pass
assert output.getvalue() == b''
print('Agile encryption and negative cases passed')
