# Scam patterns

One JSON file for each kind of scam and language. `scripts/setup_knowledge_base.py` uploads them to the Bedrock knowledge base.

| Scam | English | Spanish | Mandarin |
| --- | --- | --- | --- |
| Fake tax officer (IRS) | yes | yes | |
| Tech support | yes | yes | yes |
| Grandparent | yes | yes | |
| Lottery | yes | yes | yes |
| Romance | yes | yes | |

Each file has a `pattern_id`, a `description`, the `indicators` to look for, a few `example_scripts`, the `red_flags`, and a `severity`. To add one, copy an existing file, name it like `new-scam-en.json` and run the script again.

The example scripts have no real names or numbers in them.
