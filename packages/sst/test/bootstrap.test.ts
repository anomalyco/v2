import { expect, test, vi } from "vitest";
import { Capture, Match, Template } from "aws-cdk-lib/assertions";
import { bootstrapSST } from "../dist/bootstrap.js";
import { Stacks } from "../dist/stacks/index.js";
import { createApp } from "./constructs/helper";

vi.mock("../dist/stacks/index.js", () => ({
  Stacks: {
    deploy: vi.fn().mockResolvedValue({ status: "UPDATE_COMPLETE" }),
    isFailed: vi.fn().mockReturnValue(false),
  },
}));

test("bootstrap advances past 7.4 and runs its managed helpers on Node.js 24", async () => {
  await createApp();
  await bootstrapSST("cdk-bootstrap-bucket");

  const deploy = vi.mocked(Stacks.deploy);
  expect(deploy).toHaveBeenCalledTimes(1);
  const [{ template }] = deploy.mock.calls[0];
  const version = template.Outputs.Version.Value;
  expect(version).toMatch(/^\d+(?:\.\d+){0,2}$/);
  const [major, minor = 0] = version.split(".").map(Number);
  expect(major).toBeGreaterThanOrEqual(7);
  if (major === 7) expect(minor).toBeGreaterThanOrEqual(5);

  const bootstrap = Template.fromJSON(template);
  const bucketName = template.Outputs.BucketName.Value;
  const bucketHandlers = bootstrap.findResources("AWS::Lambda::Function", {
    Properties: { Environment: { Variables: { BUCKET_NAME: bucketName } } },
  });
  const metadataHandler = new Capture(
    Match.stringLikeRegexp(`^(${Object.keys(bucketHandlers).join("|")})$`)
  );
  bootstrap.hasResourceProperties("AWS::Events::Rule", {
    EventPattern: {
      source: Match.arrayWith(["aws.cloudformation"]),
      "detail-type": Match.arrayWith(["CloudFormation Stack Status Change"]),
    },
    Targets: Match.arrayWith([
      Match.objectLike({ Arn: { "Fn::GetAtt": [metadataHandler, "Arn"] } }),
    ]),
  });

  const autoDeleteHandler = new Capture();
  bootstrap.hasResourceProperties("Custom::S3AutoDeleteObjects", {
    BucketName: bucketName,
    ServiceToken: { "Fn::GetAtt": [autoDeleteHandler, "Arn"] },
  });

  const functions = bootstrap.findResources("AWS::Lambda::Function");
  expect(functions[metadataHandler.asString()]?.Properties.Runtime).toBe(
    "nodejs24.x"
  );
  expect(functions[autoDeleteHandler.asString()]?.Properties.Runtime).toBe(
    "nodejs24.x"
  );
});
