use clickcapture_assets::AssetServer;

fn main() {
    let dir = std::env::args_os().nth(1).expect("fixture directory");
    let server = AssetServer::start().unwrap();
    println!("{}", server.register_package("fixture", dir.into()));
    // The test owns stdin. Stop on EOF even if the test process exits early.
    std::io::stdin().read_line(&mut String::new()).unwrap();
}
