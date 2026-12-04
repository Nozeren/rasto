Feature: My first Rasto recording

  # Try it on a public practice site, then change the steps to fit the app you test.
  Scenario: Sign in to the practice site
    Given I open the-internet.herokuapp.com/login
    When I sign in as tomsmith with the password SuperSecretPassword!
    Then I see "You logged into a secure area!"
