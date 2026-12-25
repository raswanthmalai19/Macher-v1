# Notes on common scams

Short documents about how phone scams work. They're meant for an Amazon Bedrock knowledge base, so a model can look up a similar scam while it rates a call.

- `irs-scams.md`: fake tax officers who threaten arrest
- `tech-support-scams.md`: "your computer has a virus"
- `grandparent-scams.md`: a relative in trouble who needs money now
- `romance-scams.md`: someone you met online who starts asking for money
- `fraud-indicators.md`: warning signs that show up across all of them

Live calls don't use these. They're rated by `lambda/audio-processor`, which works without a knowledge base.

The CDK stack uploads the files to S3. `./scripts/setup-bedrock-resources.sh dev` then creates the knowledge base. After changing a file, deploy again and start a new ingestion job in Bedrock.

Everything here comes from public advice, such as the [FTC](https://consumer.ftc.gov/scams) and the [FBI](https://www.fbi.gov/scams-and-safety/common-scams-and-crimes). The example phrases are generic, with no real names or numbers.
