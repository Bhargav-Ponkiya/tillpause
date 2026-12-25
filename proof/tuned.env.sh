# The settings that let n8n 3.7.6 start in 512 MB: no editor, no optional modules, bounded heaps.
export PROOF_DISABLE_UI=true
export PROOF_NODE_OPTIONS=--max-old-space-size=320
export PROOF_RUNNER_HEAP=64
export PROOF_DISABLED_MODULES=inbox,agents,agent-evals,insights,external-secrets,community-packages,data-table,oauth-server,mcp,mcp-discovery,provisioning,breaking-changes,source-control,promotions,dynamic-credentials,chat-hub,sso-oidc,sso-saml,log-streaming,ldap,quick-connect,workflow-builder,favorites,redaction,instance-registry,instance-ai,mcp-registry,mcp-guard,otel,token-exchange,instance-version-history,encryption-key-manager,oauth-jwe,runtime-credentials,n8n-packages,workflow-reviews,engine-v2,policy-infrastructure,type-availability-policies,instance-reporting,inbound-auth-core,service-accounts,scim,skills,apps,knowledge,execution-limits,execution-ledger,mcp-servers,durable-leases,model-usage
