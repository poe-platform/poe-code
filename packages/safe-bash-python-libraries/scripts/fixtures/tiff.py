import base64
import json
from io import BytesIO
from pathlib import Path
from PIL import Image

cases = json.loads(Path('/fixtures.json').read_text())['cases']
outputs = []
for case in cases:
    mode, pages = case['mode'], case['pages']
    frames = [Image.frombytes(mode, (6, 4), bytes(
        (i * 37 + page * 53) % 256 for i in range(6 * 4 * len(mode))
    )) for page in range(pages)]
    if operation == 'read':
        with Image.open(BytesIO(base64.b64decode(case['data']))) as image:
            assert image.n_frames == pages, case
            for page, expected in enumerate(frames):
                image.seek(page)
                assert image.size == (6, 4) and image.mode == mode, case
                assert image.tag_v2[259] == case['tag'], case
                assert image.tobytes() == expected.tobytes(), case
    else:
        stream = BytesIO()
        frames[0].save(stream, format='TIFF', compression=case['compression'],
                       save_all=True, append_images=frames[1:])
        outputs.append(base64.b64encode(stream.getvalue()).decode())
json.dumps(outputs)
