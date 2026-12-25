# Fraud detection with a Bedrock agent

An earlier design for rating calls, in Python. It redacts personal details with Bedrock Guardrails, looks up similar scams in a knowledge base and lets a Bedrock agent rate the text.

The app doesn't use this one. Live calls are rated by `lambda/audio-processor`. The CDK stack deploys this function only when the variables below are set.

## Set it up

You need Python 3.12 and an AWS account with Bedrock access.

```bash
pip install -r requirements.txt
cd scripts
python setup_guardrails.py --region us-east-1
python setup_knowledge_base.py --region us-east-1
python setup_bedrock_agent.py --knowledge-base-id <id from the step before> --region us-east-1
```

Each script prints the ids for the next step. The knowledge base takes a few minutes to load its documents, and its OpenSearch collection costs money for as long as it exists.

Then set `BEDROCK_AGENT_ID`, `BEDROCK_AGENT_ALIAS_ID`, `GUARDRAIL_ID`, `GUARDRAIL_VERSION` and `KNOWLEDGE_BASE_ID`, and deploy from the top folder with `npx cdk deploy -c environment=dev`. To deploy only this part, use `cdk deploy --app "python3 app.py"` here with `requirements-cdk.txt` installed.

## Call it

```bash
curl -X POST https://<your endpoint>/analyze \
  -H "Content-Type: application/json" \
  -d '{"call_id": "call-1", "segment_id": "seg-1", "timestamp": 1234567890.0, "language": "en",
       "transcript_text": "This is the IRS. Pay now with gift cards or you will be arrested."}'
```

The answer has a `fraud_score` from 0 to 100, a `threat_level` (Safe, Caution or Danger), the patterns it matched and a short explanation.

## Tests

```bash
pytest tests/unit
pytest tests/properties
```

AWS is replaced by stand-ins, so they need no account.
